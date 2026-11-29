import request from 'supertest';
import { startTestApp, type TestApp, type TestUser } from './utils/test-app.js';

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp('lulumba_users_e2e');
}, 120_000);

afterAll(async () => {
  await t?.stop();
});

const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const profile = (viewer: TestUser, userId: string) =>
  request(t.http).get(`/api/v1/users/${userId}`).set(as(viewer));
const follow = (u: TestUser, other: TestUser) =>
  request(t.http)
    .post(`/api/v1/users/${other.id}/follow`)
    .set(as(u))
    .expect(200);

describe('GET /users/:userId', () => {
  it('shows the profile, counts and how you relate', async () => {
    const [me, ama, fan] = [await t.user(), await t.user(), await t.user()];
    await follow(fan, ama);
    await follow(ama, me);
    await t.createPost(ama);
    await t.createPost(ama, 'followers');

    const res = await profile(me, ama.id).expect(200);
    expect(res.body.data).toMatchObject({
      userId: ama.id,
      displayName: ama.name,
      username: null,
      followersCount: 1,
      followingCount: 1,
      // Not following: followers-only posts don't count.
      postsCount: 1,
      isFollowing: false,
      isFollowedBy: true,
      isMe: false,
    });
    expect(res.body.data.joinedAt).toEqual(expect.any(String));

    await follow(me, ama);
    const following = await profile(me, ama.id).expect(200);
    expect(following.body.data).toMatchObject({
      followersCount: 2,
      postsCount: 2,
      isFollowing: true,
    });

    const own = await profile(ama, ama.id).expect(200);
    expect(own.body.data).toMatchObject({
      isMe: true,
      isFollowing: false,
      isFollowedBy: false,
      postsCount: 2,
    });
  });

  it('is 404 for unknown, disabled and blocked users', async () => {
    const [me, blocked, disabled] = [
      await t.user(),
      await t.user(),
      await t.user(),
    ];
    await profile(me, '999999').expect(404);

    await t.connection
      .collection('profiles')
      .updateOne(
        { externalUserId: disabled.id },
        { $set: { isActive: false } },
      );
    await profile(me, disabled.id).expect(404);

    await t.connection.collection('blocks').insertOne({
      blockerId: blocked.id,
      blockedId: me.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await profile(me, blocked.id).expect(404);

    await request(t.http).get(`/api/v1/users/${me.id}`).expect(401);
  });
});

describe('GET /users?username=', () => {
  it('finds a user by handle, case-insensitively', async () => {
    const [me, kofi] = [await t.user(), await t.user()];
    await t.connection
      .collection('profiles')
      .updateOne(
        { externalUserId: kofi.id },
        { $set: { username: 'kofi.asante' } },
      );

    const res = await request(t.http)
      .get('/api/v1/users')
      .query({ username: 'Kofi.Asante' })
      .set(as(me))
      .expect(200);
    expect(res.body.data).toMatchObject({
      userId: kofi.id,
      username: 'kofi.asante',
    });

    await request(t.http)
      .get('/api/v1/users')
      .query({ username: 'nobody.here' })
      .set(as(me))
      .expect(404);
    await request(t.http).get('/api/v1/users').set(as(me)).expect(400);
  });
});
