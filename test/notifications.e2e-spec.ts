import request from 'supertest';
import { startTestApp, type TestApp, type TestUser } from './utils/test-app.js';

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp('lulumba_notifications_e2e');
}, 120_000);

afterAll(async () => {
  await t?.stop();
});

const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });

interface Item {
  id: string;
  type: string;
  actor: { userId: string };
  postId: string | null;
  commentId: string | null;
  replyId: string | null;
  text: string | null;
  isRead: boolean;
}

async function inbox(u: TestUser, query: Record<string, string> = {}) {
  const res = await request(t.http)
    .get('/api/v1/notifications')
    .query(query)
    .set(as(u))
    .expect(200);
  return res.body.data as Item[];
}
const unread = async (u: TestUser) =>
  (
    await request(t.http)
      .get('/api/v1/notifications/unread-count')
      .set(as(u))
      .expect(200)
  ).body.data.count as number;

const follow = (u: TestUser, other: TestUser) =>
  request(t.http)
    .post(`/api/v1/users/${other.id}/follow`)
    .set(as(u))
    .expect(200);
const comment = (
  u: TestUser,
  postId: string,
  body: string,
  mentions?: string[],
) =>
  request(t.http)
    .post(`/api/v1/posts/${postId}/comments`)
    .set(as(u))
    .send({ body, mentions })
    .expect(201);
const block = (blocker: TestUser, blocked: TestUser) =>
  t.connection.collection('blocks').insertOne({
    blockerId: blocker.id,
    blockedId: blocked.id,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

describe('notifications', () => {
  it('notifies follows, likes, comments, replies and comment likes', async () => {
    const [me, fan] = [await t.user(), await t.user()];
    const postId = await t.createPost(me);

    await follow(fan, me);
    await request(t.http)
      .put(`/api/v1/posts/${postId}/like`)
      .set(as(fan))
      .expect(200);
    const myComment = (await comment(me, postId, 'Thanks all')).body.data
      .id as string;
    const fanComment = (await comment(fan, postId, 'Love this')).body.data
      .id as string;
    const reply = await request(t.http)
      .post(`/api/v1/comments/${myComment}/replies`)
      .set(as(fan))
      .send({ body: 'You are welcome' })
      .expect(201);
    await request(t.http)
      .put(`/api/v1/comments/${myComment}/like`)
      .set(as(fan))
      .expect(200);

    const items = await inbox(me);
    // Newest first; nothing about my own comment.
    expect(items.map((i) => i.type)).toEqual([
      'comment_like',
      'comment_reply',
      'post_comment',
      'post_like',
      'new_follower',
    ]);
    expect(items.every((i) => i.actor.userId === fan.id && !i.isRead)).toBe(
      true,
    );
    expect(items[1]).toMatchObject({
      postId,
      commentId: myComment,
      replyId: reply.body.data.id,
      text: 'You are welcome',
    });
    expect(items[2]).toMatchObject({
      commentId: fanComment,
      text: 'Love this',
    });
    expect(items[4]).toMatchObject({ postId: null, commentId: null });
    expect(await unread(me)).toBe(5);
    // The fan did everything themselves: nothing for them.
    expect(await inbox(fan)).toEqual([]);
  });

  it('notifies likes and follows once, even after undo and redo', async () => {
    const [me, fan] = [await t.user(), await t.user()];
    const postId = await t.createPost(me);
    for (let i = 0; i < 3; i++) {
      await request(t.http)
        .put(`/api/v1/posts/${postId}/like`)
        .set(as(fan))
        .expect(200);
      await request(t.http)
        .delete(`/api/v1/posts/${postId}/like`)
        .set(as(fan))
        .expect(200);
      await follow(fan, me);
      await request(t.http)
        .delete(`/api/v1/users/${me.id}/follow`)
        .set(as(fan))
        .expect(204);
    }
    expect((await inbox(me)).map((i) => i.type).sort()).toEqual([
      'new_follower',
      'post_like',
    ]);
  });

  it('notifies @mentions people who can see the post, once', async () => {
    const [me, ama, outsider, kofi] = [
      await t.user(),
      await t.user(),
      await t.user(),
      await t.user(),
    ];
    await follow(ama, me);
    await follow(kofi, me);

    const res = await request(t.http)
      .post('/api/v1/posts')
      .set(as(me))
      .send({
        caption: 'Shout out to @ama and @outsider',
        visibility: 'followers',
        // Duplicates, myself and unknown ids are ignored.
        mentions: [ama.id, ama.id, outsider.id, me.id, '999999'],
      })
      .expect(201);
    const postId = res.body.data.id as string;

    expect(await inbox(ama)).toEqual([
      expect.objectContaining({
        type: 'mention',
        postId,
        commentId: null,
        text: 'Shout out to @ama and @outsider',
      }),
    ]);
    // Can't see a followers-only post: not notified.
    expect(await inbox(outsider)).toEqual([]);

    // In a comment: the post's author gets "commented", not also "mention".
    await comment(kofi, postId, '@me @ama agreed', [me.id, ama.id]);
    expect((await inbox(me)).map((i) => i.type)).toContain('post_comment');
    expect((await inbox(me)).map((i) => i.type)).not.toContain('mention');
    expect((await inbox(ama)).map((i) => i.type)).toEqual([
      'mention',
      'mention',
    ]);

    await request(t.http)
      .post('/api/v1/posts')
      .set(as(me))
      .send({ caption: 'x', visibility: 'public', mentions: 'nope' })
      .expect(400);
  });

  it('never notifies across a block, and hides blocked actors', async () => {
    const [me, troll, later] = [await t.user(), await t.user(), await t.user()];
    const postId = await t.createPost(me);
    await block(me, troll);
    await follow(later, me);
    // The post is hidden from the troll, so they can't comment at all.
    await request(t.http)
      .post(`/api/v1/posts/${postId}/comments`)
      .set(as(troll))
      .send({ body: 'hi' })
      .expect(404);
    await request(t.http)
      .post(`/api/v1/users/${me.id}/follow`)
      .set(as(troll))
      .expect(403);
    expect((await inbox(me)).map((i) => i.actor.userId)).toEqual([later.id]);

    // Blocking someone later also hides what they did before.
    await block(me, later);
    expect(await inbox(me)).toEqual([]);
  });

  it('marks some or all as read, and filters unread', async () => {
    const [me, a, b, c] = [
      await t.user(),
      await t.user(),
      await t.user(),
      await t.user(),
    ];
    for (const u of [a, b, c]) await follow(u, me);
    const [first, second] = await inbox(me);

    const some = await request(t.http)
      .post('/api/v1/notifications/read')
      .set(as(me))
      .send({ ids: [first!.id, first!.id] })
      .expect(200);
    expect(some.body.data).toEqual({ updated: 1 });
    expect(await unread(me)).toBe(2);
    expect(
      (await inbox(me, { unread: 'true' })).map((i) => i.id),
    ).not.toContain(first!.id);

    // Someone else's ids are ignored.
    await request(t.http)
      .post('/api/v1/notifications/read')
      .set(as(a))
      .send({ ids: [second!.id] })
      .expect(200);
    expect(await unread(me)).toBe(2);

    const all = await request(t.http)
      .post('/api/v1/notifications/read')
      .set(as(me))
      .expect(200);
    expect(all.body.data).toEqual({ updated: 2 });
    expect(await unread(me)).toBe(0);
    expect((await inbox(me)).every((i) => i.isRead)).toBe(true);

    await request(t.http)
      .post('/api/v1/notifications/read')
      .set(as(me))
      .send({ ids: ['not-an-id'] })
      .expect(400);
    await request(t.http).get('/api/v1/notifications').expect(401);
  });

  it('removes notifications when the post, comment or reply is deleted', async () => {
    const [me, fan] = [await t.user(), await t.user()];
    const postId = await t.createPost(me);
    const fanComment = (await comment(fan, postId, 'First')).body.data
      .id as string;
    const myComment = (await comment(me, postId, 'Mine')).body.data
      .id as string;
    const reply = await request(t.http)
      .post(`/api/v1/comments/${myComment}/replies`)
      .set(as(fan))
      .send({ body: 'A reply' })
      .expect(201);

    await request(t.http)
      .delete(`/api/v1/replies/${reply.body.data.id}`)
      .set(as(fan))
      .expect(200);
    expect((await inbox(me)).map((i) => i.type)).toEqual(['post_comment']);

    await request(t.http)
      .delete(`/api/v1/comments/${fanComment}`)
      .set(as(fan))
      .expect(200);
    expect(await inbox(me)).toEqual([]);

    await request(t.http)
      .put(`/api/v1/posts/${postId}/like`)
      .set(as(fan))
      .expect(200);
    expect(await inbox(me)).toHaveLength(1);
    await request(t.http)
      .delete(`/api/v1/posts/${postId}`)
      .set(as(me))
      .expect(200);
    expect(await inbox(me)).toEqual([]);
  });
});
