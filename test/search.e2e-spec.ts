import request from 'supertest';
import { startTestApp, type TestApp, type TestUser } from './utils/test-app.js';

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp('lulumba_search_e2e');
}, 120_000);

afterAll(async () => {
  await t?.stop();
});

const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const search = (
  u: TestUser,
  what: 'posts' | 'users',
  query: Record<string, string | number>,
) => request(t.http).get(`/api/v1/search/${what}`).query(query).set(as(u));
const ids = (res: request.Response): string[] =>
  res.body.data.map(
    (item: { id?: string; user?: { userId: string } }) =>
      item.id ?? item.user!.userId,
  );

async function post(
  owner: TestUser,
  caption: string,
  visibility: 'public' | 'followers' = 'public',
) {
  const res = await request(t.http)
    .post('/api/v1/posts')
    .set(as(owner))
    .send({ caption, visibility })
    .expect(201);
  return res.body.data.id as string;
}

describe('GET /search/posts', () => {
  it('finds caption words, newest first, only where you may look', async () => {
    const [me, friend, stranger, blocked] = [
      await t.user(),
      await t.user(),
      await t.user(),
      await t.user(),
    ];
    await request(t.http)
      .post(`/api/v1/users/${friend.id}/follow`)
      .set(as(me))
      .expect(200);
    await t.connection.collection('blocks').insertOne({
      blockerId: me.id,
      blockedId: blocked.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const older = await post(stranger, 'Fresh kente cloth for sale');
    const friendsOnly = await post(friend, 'Kente from Bonwire', 'followers');
    const strangersOnly = await post(stranger, 'Secret kente', 'followers');
    const fromBlocked = await post(blocked, 'Blocked kente');
    const unrelated = await post(stranger, 'Fresh fish today');
    const newer = await post(stranger, 'More KENTE arrived');

    const res = await search(me, 'posts', { q: 'kente' }).expect(200);
    expect(ids(res)).toEqual([newer, friendsOnly, older]);
    for (const hidden of [strangersOnly, fromBlocked, unrelated]) {
      expect(ids(res)).not.toContain(hidden);
    }

    // Any of the words matches, like most search boxes.
    expect(ids(await search(me, 'posts', { q: 'fresh kente' }))).toEqual(
      expect.arrayContaining([older, unrelated]),
    );
    // Special characters are plain text, never query syntax.
    await search(me, 'posts', { q: '"-kente' }).expect(200);
    await search(me, 'posts', { q: 'k' }).expect(400);

    // Cursor pages.
    const first = await search(me, 'posts', { q: 'kente', limit: 2 });
    expect(first.body.meta.hasMore).toBe(true);
    const second = await search(me, 'posts', {
      q: 'kente',
      limit: 2,
      cursor: first.body.meta.nextCursor,
    });
    expect([...ids(first), ...ids(second)]).toEqual([
      newer,
      friendsOnly,
      older,
    ]);

    // ?type= narrows to media sections; text-only posts have no type.
    expect(
      ids(await search(me, 'posts', { q: 'kente', type: 'video' })),
    ).toEqual([]);
  });
});

describe('GET /search/users', () => {
  it('matches the start of a name or username word', async () => {
    const [me, ama, sam, kofi, blocked] = [
      t.newUser({ name: 'Me Myself' }),
      t.newUser({ name: 'Ama Mensah' }),
      t.newUser({ name: 'Sam Owusu' }),
      t.newUser({ name: 'Kofi Boateng' }),
      t.newUser({ name: 'Amanda Blocked' }),
    ];
    const tokens = new Map<number, string>();
    for (const user of [me, ama, sam, kofi, blocked]) {
      tokens.set(user.id, await t.signIn(user));
    }
    const viewer: TestUser = {
      id: String(me.id),
      name: me.name,
      token: tokens.get(me.id)!,
    };
    await t.connection
      .collection('profiles')
      .updateOne(
        { externalUserId: String(kofi.id) },
        { $set: { username: 'kofi.amankwah' } },
      );
    await t.connection.collection('blocks').insertOne({
      blockerId: String(blocked.id),
      blockedId: String(me.id),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await request(t.http)
      .post(`/api/v1/users/${ama.id}/follow`)
      .set(as(viewer))
      .expect(200);

    const res = await search(viewer, 'users', { q: 'AM' }).expect(200);
    // "Sam" does not start with "am"; the blocked user is hidden.
    expect(ids(res).sort()).toEqual([String(ama.id), String(kofi.id)].sort());
    const amaItem = res.body.data.find(
      (item: { user: { userId: string } }) =>
        item.user.userId === String(ama.id),
    );
    expect(amaItem).toMatchObject({ isFollowing: true, isMe: false });

    // Regex characters are matched literally.
    expect(ids(await search(viewer, 'users', { q: '.*' }))).toEqual([]);
  });
});
