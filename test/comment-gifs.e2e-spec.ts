import request from 'supertest';
import { startTestApp, type TestApp, type TestUser } from './utils/test-app.js';

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp('lulumba_comment_gifs_e2e');
}, 120_000);

afterAll(async () => {
  await t?.stop();
});

beforeEach(() => {
  t.giphy.failWith = null;
});

const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const GIPHY_MEDIA = 'https://media.giphy.test/media';
const CDN = 'https://cdn.example.test/media/';

const GIF_FILE = Buffer.concat([
  Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00', 'latin1'),
  Buffer.alloc(2048),
]);
const PNG_FILE = Buffer.concat([
  Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489',
    'hex',
  ),
  Buffer.alloc(2048),
]);

const giphyGif = (id: string) => ({
  source: 'giphy',
  giphyId: id,
  mediaId: null,
  url: `${GIPHY_MEDIA}/${id}/200w.gif`,
  mp4Url: `${GIPHY_MEDIA}/${id}/200w.mp4`,
  stillUrl: `${GIPHY_MEDIA}/${id}/200w_s.gif`,
  width: 200,
  height: 150,
  title: expect.any(String),
});

const commentOn = (u: TestUser, postId: string, content: object) =>
  request(t.http)
    .post(`/api/v1/posts/${postId}/comments`)
    .set(as(u))
    .send(content);

async function uploadFile(u: TestUser, file: Buffer, name: string) {
  const res = await request(t.http)
    .post('/api/v1/media/uploads')
    .set(as(u))
    .field('mediaType', 'image')
    .attach('file', file, name)
    .expect(201);
  return res.body.data as { id: string; fileUrl: string };
}

describe('GIF search', () => {
  it('lists trending and matching GIFs, without ones rated above pg-13', async () => {
    const u = await t.user();
    const trending = await request(t.http)
      .get('/api/v1/gifs/trending')
      .query({ limit: 3 })
      .set(as(u))
      .expect(200);
    expect(trending.body.data).toEqual({
      items: [giphyGif('thanks1'), giphyGif('thanks2'), giphyGif('wow1')],
      nextOffset: 3,
    });
    const sent = t.giphy.requests.at(-1)!;
    expect(sent.searchParams.get('rating')).toBe('pg-13');

    const search = await request(t.http)
      .get('/api/v1/gifs/search')
      .query({ q: ' thank ' })
      .set(as(u))
      .expect(200);
    // "Thanks Adult GIF" is rated r: left out even if GIPHY sends it.
    expect(
      search.body.data.items.map((g: { giphyId: string }) => g.giphyId),
    ).toEqual(['thanks1', 'thanks2']);
    expect(search.body.data.nextOffset).toBeNull();
  });

  it('caches results, validates the query and needs sign-in', async () => {
    const u = await t.user();
    const query = { q: 'wow', limit: 5 };
    await request(t.http).get('/api/v1/gifs/search').query(query).set(as(u));
    const before = t.giphy.requests.length;
    await request(t.http)
      .get('/api/v1/gifs/search')
      .query(query)
      .set(as(u))
      .expect(200);
    expect(t.giphy.requests).toHaveLength(before);

    await request(t.http).get('/api/v1/gifs/search').set(as(u)).expect(400);
    await request(t.http)
      .get('/api/v1/gifs/search')
      .query({ q: 'x', limit: 51 })
      .set(as(u))
      .expect(400);
    await request(t.http).get('/api/v1/gifs/trending').expect(401);
  });

  it('answers 503 when GIPHY is down', async () => {
    const u = await t.user();
    t.giphy.failWith = 500;
    const res = await request(t.http)
      .get('/api/v1/gifs/search')
      .query({ q: 'never cached' })
      .set(as(u))
      .expect(503);
    expect(JSON.stringify(res.body)).not.toContain('giphy.test');
  });
});

describe('GIFs on comments and replies', () => {
  it('posts a GIPHY GIF with or without text', async () => {
    const owner = await t.user();
    const fan = await t.user();
    const postId = await t.createPost(owner);

    const only = await commentOn(fan, postId, {
      gif: { giphyId: 'thanks1' },
    }).expect(201);
    expect(only.body.data).toMatchObject({
      body: '',
      gif: { ...giphyGif('thanks1'), title: 'Thank You GIF' },
    });
    const both = await commentOn(fan, postId, {
      body: 'Love it',
      gif: { giphyId: 'wow1' },
    }).expect(201);
    expect(both.body.data).toMatchObject({
      body: 'Love it',
      gif: giphyGif('wow1'),
    });
    const plain = await commentOn(fan, postId, { body: 'No GIF' }).expect(201);
    expect(plain.body.data.gif).toBeNull();

    const list = await request(t.http)
      .get(`/api/v1/posts/${postId}/comments`)
      .expect(200);
    expect(
      list.body.data.map((c: { gif: { giphyId: string } | null }) =>
        c.gif ? c.gif.giphyId : null,
      ),
    ).toEqual(['thanks1', 'wow1', null]);

    // The post's author sees "GIF" for a comment that is only a GIF.
    const inbox = await request(t.http)
      .get('/api/v1/notifications')
      .set(as(owner))
      .expect(200);
    expect(inbox.body.data.map((n: { text: string | null }) => n.text)).toEqual(
      expect.arrayContaining(['GIF', 'Love it']),
    );
  });

  it('rejects unknown, too-rated or ambiguous GIFs, and empty comments', async () => {
    const owner = await t.user();
    const postId = await t.createPost(owner);
    const bad = async (content: object) =>
      commentOn(owner, postId, content).expect(400);

    await bad({});
    await bad({ body: '   ' });
    await bad({ gif: {} });
    await bad({ gif: { giphyId: 'nope' } });
    await bad({ gif: { giphyId: 'rated1' } });
    await bad({
      gif: { giphyId: 'thanks1', mediaId: '665f1c2e8b3a4d0012ab34cd' },
    });
    await bad({ gif: { giphyId: '../../v1/gifs/trending' } });
    // Only the server decides a GIF's URLs.
    await bad({ gif: { giphyId: 'thanks1', url: 'https://evil.test/x.gif' } });
    await bad({ gif: 'thanks1' });

    t.giphy.failWith = 500;
    await commentOn(owner, postId, { gif: { giphyId: 'thanks2' } }).expect(503);
  });

  it('puts your own uploaded GIF on a reply, and keeps it while in use', async () => {
    const owner = await t.user();
    const fan = await t.user();
    const postId = await t.createPost(owner);
    const parent = (await commentOn(owner, postId, { body: 'Hi' }).expect(201))
      .body.data.id as string;
    const gif = await uploadFile(fan, GIF_FILE, 'party.gif');
    const png = await uploadFile(fan, PNG_FILE, 'photo.png');
    const ownerGif = await uploadFile(owner, GIF_FILE, 'mine.gif');
    const replyWith = (content: object) =>
      request(t.http)
        .post(`/api/v1/comments/${parent}/replies`)
        .set(as(fan))
        .send(content);

    await replyWith({ gif: { mediaId: png.id } }).expect(400);
    await replyWith({ gif: { mediaId: ownerGif.id } }).expect(400);
    const reply = await replyWith({ gif: { mediaId: gif.id } }).expect(201);
    expect(reply.body.data).toMatchObject({
      body: '',
      gif: {
        source: 'upload',
        giphyId: null,
        mediaId: gif.id,
        url: gif.fileUrl,
        mp4Url: null,
        stillUrl: null,
        title: null,
      },
    });
    expect(gif.fileUrl.startsWith(CDN)).toBe(true);

    const replies = await request(t.http)
      .get(`/api/v1/comments/${parent}/replies`)
      .expect(200);
    expect(replies.body.data[0].gif.url).toBe(gif.fileUrl);

    // The GIF can't be deleted while the reply shows it.
    await request(t.http)
      .delete(`/api/v1/media/${gif.id}`)
      .set(as(fan))
      .expect(409);
    await request(t.http)
      .delete(`/api/v1/replies/${reply.body.data.id}`)
      .set(as(fan))
      .expect(200);
    await request(t.http)
      .delete(`/api/v1/media/${gif.id}`)
      .set(as(fan))
      .expect(200);
  });

  it('edits text and GIF separately, never leaving the comment empty', async () => {
    const owner = await t.user();
    const postId = await t.createPost(owner);
    const id = (
      await commentOn(owner, postId, { gif: { giphyId: 'thanks1' } }).expect(
        201,
      )
    ).body.data.id as string;
    const edit = (content: object) =>
      request(t.http)
        .patch(`/api/v1/comments/${id}`)
        .set(as(owner))
        .send(content);

    await edit({}).expect(400);
    await edit({ gif: null }).expect(400);
    await edit({ body: '' }).expect(200);

    const texted = await edit({ body: 'Thanks!' }).expect(200);
    expect(texted.body.data).toMatchObject({
      body: 'Thanks!',
      gif: { giphyId: 'thanks1' },
      isEdited: true,
    });
    const swapped = await edit({ gif: { giphyId: 'wow1' } }).expect(200);
    expect(swapped.body.data).toMatchObject({
      body: 'Thanks!',
      gif: { giphyId: 'wow1' },
    });
    const removed = await edit({ gif: null }).expect(200);
    expect(removed.body.data).toMatchObject({ body: 'Thanks!', gif: null });
    await edit({ body: '' }).expect(400);
  });
});
