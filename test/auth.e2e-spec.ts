import type { GhanaWorksUser } from '@modules/auth/ghanaworks/ghanaworks.client.js';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { generateKeyPairSync } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Connection } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  CLIENT_ID,
  CLIENT_SECRET,
  FakeGhanaWorks,
} from './utils/fake-ghanaworks.js';

const FRONTEND_URL = 'https://social.example.test';
const REDIRECT_URI = 'https://api.social.example.test/api/v1/auth/callback';
const CSRF = { Origin: FRONTEND_URL, 'x-csrf-protection': '1' };

let mongo: MongoMemoryServer;
let ghanaWorks: FakeGhanaWorks;
let connection: Connection;
let app: NestExpressApplication;
let http: App;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  ghanaWorks = new FakeGhanaWorks();
  await ghanaWorks.start();
  ghanaWorks.redirectUri = REDIRECT_URI;

  // Set before AppModule loads. Empty values stop a developer's .env from
  // leaking in: dotenv never overrides variables that already exist.
  Object.assign(process.env, {
    APP_ENV: 'test',
    LOG_LEVEL: 'fatal',
    MONGODB_URI: mongo.getUri('lulumba_auth_e2e'),
    MONGODB_DNS_SERVERS: '',
    GHANAWORKS_URL: ghanaWorks.baseUrl,
    GHANAWORKS_CLIENT_ID: CLIENT_ID,
    GHANAWORKS_CLIENT_SECRET: CLIENT_SECRET,
    GHANAWORKS_REDIRECT_URI: REDIRECT_URI,
    // Empty = the built-in default scopes, whatever the developer's .env says.
    GHANAWORKS_SCOPES: '',
    FRONTEND_URL,
    THROTTLE_LIMIT: '10000',
    DEV_SHOW_TOKENS: '',
    COOKIE_SECURE: 'true',
    TRUST_PROXY_HOPS: '0',
    // No FFmpeg work in auth tests.
    WATERMARK_WORKER_ENABLED: 'false',
    // Validated at startup; never connected to by these tests.
    STORAGE_DRIVER: 'ftp',
    FTP_HOST: 'ftp.invalid',
    FTP_USERNAME: 'test',
    FTP_PASSWORD: 'test',
  });

  const { validateEnv } = await import('@common/config/env.validation.js');
  const { createDatabaseConnection } =
    await import('@common/config/database.config.js');
  const { AppModule } = await import('../src/app.module.js');
  const { configureApp } = await import('../src/app.setup.js');

  const env = validateEnv(process.env);
  connection = await createDatabaseConnection(env);
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.forRoot(connection)],
  }).compile();
  app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app, env);
  await app.init();
  await connection.syncIndexes();
  http = app.getHttpServer() as App;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await ghanaWorks?.stop();
  await mongo?.stop();
});

let lastUserId = 2000;
function ghanaWorksUser(
  overrides: Partial<GhanaWorksUser> = {},
): GhanaWorksUser {
  lastUserId += 1;
  return {
    id: lastUserId,
    account_type: 'user',
    name: `User ${lastUserId}`,
    image_url: `https://ghanaworks.test/pic/${lastUserId}.jpg`,
    status: 'active',
    ...overrides,
  };
}

function cookieFrom(res: request.Response, name: string): string | undefined {
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  return cookies.find((cookie) => cookie.startsWith(`${name}=`));
}

const pair = (setCookie: string) => setCookie.split(';')[0];

/** GET /auth/login, then what GhanaWorks would redirect back with. */
async function startLogin(user: GhanaWorksUser) {
  const res = await request(http).get('/api/v1/auth/login').expect(302);
  const location = new URL(res.headers.location as string);
  const code = ghanaWorks.issueCode(
    user,
    location.searchParams.get('code_challenge')!,
  );
  return {
    location,
    code,
    state: location.searchParams.get('state')!,
    oauthCookie: cookieFrom(res, 'lumumba_oauth')!,
  };
}

/** Full sign-in: login -> GhanaWorks -> callback -> refresh. */
async function signIn(user: GhanaWorksUser) {
  const { code, state, oauthCookie } = await startLogin(user);
  const callback = await request(http)
    .get('/api/v1/auth/callback')
    .query({ code, state })
    .set('Cookie', pair(oauthCookie))
    .expect(302);
  expect(callback.headers.location).toBe(`${FRONTEND_URL}/`);

  const refreshed = await refresh(pair(cookieFrom(callback, 'lumumba_rt')!));
  expect(refreshed.status).toBe(200);
  return {
    accessToken: refreshed.body.data.accessToken as string,
    cookie: pair(cookieFrom(refreshed, 'lumumba_rt')!),
  };
}

function refresh(cookie: string) {
  return request(http)
    .post('/api/v1/auth/refresh')
    .set(CSRF)
    .set('Cookie', cookie);
}

function me(token: string) {
  return request(http)
    .get('/api/v1/auth/me')
    .set('Authorization', `Bearer ${token}`);
}

describe('sign in with GhanaWorks', () => {
  it('redirects to GhanaWorks authorize with PKCE and state', async () => {
    const { location, oauthCookie } = await startLogin(ghanaWorksUser());

    expect(`${location.origin}${location.pathname}`).toBe(
      `${ghanaWorks.baseUrl}/oauth/authorize`,
    );
    expect(Object.fromEntries(location.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: 'profile profile.write users.read favorites.read favorites.write',
      code_challenge_method: 'S256',
    });
    expect(location.searchParams.has('prompt')).toBe(false);
    expect(oauthCookie).toMatch(/HttpOnly/);
    expect(oauthCookie).toMatch(/SameSite=Lax/);
    expect(oauthCookie).toMatch(/Path=\/api\/v1\/auth\/callback/);
  });

  it('signs in, creates the profile from /auth/me and keeps tokens out of the URL', async () => {
    const user = ghanaWorksUser({ name: 'Ama Mensah' });
    const { code, state, oauthCookie } = await startLogin(user);

    const callback = await request(http)
      .get('/api/v1/auth/callback')
      .query({ code, state })
      .set('Cookie', pair(oauthCookie))
      .expect(302);
    expect(callback.headers.location).toBe(`${FRONTEND_URL}/`);
    const refreshCookie = cookieFrom(callback, 'lumumba_rt')!;
    expect(refreshCookie).toMatch(/HttpOnly/);
    expect(refreshCookie).toMatch(/Secure/);
    // APP_ENV=test is not production: cross-site (see auth-origins specs).
    expect(refreshCookie).toMatch(/SameSite=None/);
    expect(refreshCookie).toMatch(/Path=\/api\/v1\/auth/);

    const refreshed = await refresh(pair(refreshCookie)).expect(200);
    const profile = await me(refreshed.body.data.accessToken).expect(200);
    expect(profile.body.data).toMatchObject({
      externalUserId: String(user.id),
      displayName: 'Ama Mensah',
      avatarUrl: user.image_url,
    });
  });

  it('updates the same profile on later logins (no duplicates)', async () => {
    const user = ghanaWorksUser();
    await signIn(user);
    await signIn({ ...user, name: 'New Name' });

    const profiles = await connection
      .collection('profiles')
      .find({ externalUserId: String(user.id) })
      .toArray();
    expect(profiles).toHaveLength(1);
    expect(profiles[0].displayName).toBe('New Name');
  });

  it('does not create duplicates under concurrent first logins', async () => {
    const { ProfilesService } =
      await import('@modules/profiles/service/profiles.service.js');
    const profiles = app.get(ProfilesService, { strict: false });
    const user = ghanaWorksUser();

    await Promise.all(
      Array.from({ length: 10 }, () => profiles.syncFromGhanaWorks(user)),
    );
    expect(
      await connection
        .collection('profiles')
        .countDocuments({ externalUserId: String(user.id) }),
    ).toBe(1);
  });

  it('rejects a callback with a wrong or missing state', async () => {
    const { code, oauthCookie } = await startLogin(ghanaWorksUser());

    const wrongState = await request(http)
      .get('/api/v1/auth/callback')
      .query({ code, state: 'forged' })
      .set('Cookie', pair(oauthCookie))
      .expect(302);
    expect(wrongState.headers.location).toBe(
      `${FRONTEND_URL}/?auth_error=login_failed`,
    );
    expect(cookieFrom(wrongState, 'lumumba_rt')).toBeUndefined();

    const noCookie = await request(http)
      .get('/api/v1/auth/callback')
      .query({ code, state: 'x' })
      .expect(302);
    expect(noCookie.headers.location).toContain('auth_error=login_failed');
  });

  it('passes GhanaWorks errors back to the frontend', async () => {
    const res = await request(http)
      .get('/api/v1/auth/callback')
      .query({ error: 'access_denied', state: 'x' })
      .expect(302);
    expect(res.headers.location).toBe(
      `${FRONTEND_URL}/?auth_error=access_denied`,
    );

    const odd = await request(http)
      .get('/api/v1/auth/callback')
      .query({ error: '<script>', state: 'x' })
      .expect(302);
    expect(odd.headers.location).toBe(
      `${FRONTEND_URL}/?auth_error=login_failed`,
    );
  });

  it('silent sign-in (prompt=none) reports login_required when signed out', async () => {
    const res = await request(http)
      .get('/api/v1/auth/login')
      .query({ prompt: 'none' })
      .expect(302);
    const location = new URL(res.headers.location as string);
    expect(location.searchParams.get('prompt')).toBe('none');

    const callback = await request(http)
      .get('/api/v1/auth/callback')
      .query({
        error: 'access_denied',
        state: location.searchParams.get('state'),
      })
      .set('Cookie', pair(cookieFrom(res, 'lumumba_oauth')!))
      .expect(302);
    expect(callback.headers.location).toBe(
      `${FRONTEND_URL}/?auth_error=login_required`,
    );

    await request(http)
      .get('/api/v1/auth/login')
      .query({ prompt: 'login' })
      .expect(400);
  });

  it('silent sign-in completes like a normal one when signed in', async () => {
    const user = ghanaWorksUser();
    const res = await request(http)
      .get('/api/v1/auth/login')
      .query({ prompt: 'none' })
      .expect(302);
    const location = new URL(res.headers.location as string);
    const code = ghanaWorks.issueCode(
      user,
      location.searchParams.get('code_challenge')!,
    );

    const callback = await request(http)
      .get('/api/v1/auth/callback')
      .query({ code, state: location.searchParams.get('state') })
      .set('Cookie', pair(cookieFrom(res, 'lumumba_oauth')!))
      .expect(302);
    expect(callback.headers.location).toBe(`${FRONTEND_URL}/`);
    expect(cookieFrom(callback, 'lumumba_rt')).toBeDefined();
  });

  it('only lets active normal user accounts sign in', async () => {
    for (const user of [
      ghanaWorksUser({ account_type: 'company' }),
      ghanaWorksUser({ status: 'inactive' }),
    ]) {
      const { code, state, oauthCookie } = await startLogin(user);
      const callback = await request(http)
        .get('/api/v1/auth/callback')
        .query({ code, state })
        .set('Cookie', pair(oauthCookie))
        .expect(302);
      expect(callback.headers.location).toBe(
        `${FRONTEND_URL}/?auth_error=account_not_allowed`,
      );
      expect(cookieFrom(callback, 'lumumba_rt')).toBeUndefined();
    }
  });

  it('tells the frontend why the code exchange failed', async () => {
    const callbackWith = async (status: number, body: unknown = {}) => {
      const { code, state, oauthCookie } = await startLogin(ghanaWorksUser());
      ghanaWorks.failNext('/oauth/token', status, body);
      const res = await request(http)
        .get('/api/v1/auth/callback')
        .query({ code, state })
        .set('Cookie', pair(oauthCookie))
        .expect(302);
      return new URL(res.headers.location as string).searchParams.get(
        'auth_error',
      );
    };

    expect(await callbackWith(401, { error: 'invalid_client' })).toBe(
      'invalid_client',
    );
    expect(await callbackWith(429)).toBe('rate_limited');
    expect(await callbackWith(503)).toBe('ghanaworks_unavailable');
    expect(await callbackWith(400, { error: 'invalid_grant' })).toBe(
      'login_failed',
    );
  });
});

describe('access tokens', () => {
  const otherKey = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  }).privateKey;

  it('requires a token on every non-public route', async () => {
    await request(http).get('/api/v1/auth/me').expect(401);
    await me('not-a-jwt').expect(401);
    await request(http).get('/health').expect(200);
  });

  it('rejects forged, expired and wrong-audience tokens', async () => {
    const user = ghanaWorksUser();
    await signIn(user);
    const sub = String(user.id);
    const now = Math.floor(Date.now() / 1000);

    await me(await ghanaWorks.sign({ aud: CLIENT_ID, sub }, otherKey)).expect(
      401,
    );
    await me(
      await ghanaWorks.sign({
        aud: CLIENT_ID,
        sub,
        iat: now - 1000,
        exp: now - 100,
      }),
    ).expect(401);
    await me(await ghanaWorks.sign({ aud: 'another-portal', sub })).expect(401);
    // Valid GhanaWorks token, but the user never signed in here.
    await me(await ghanaWorks.sign({ aud: CLIENT_ID, sub: '999999' })).expect(
      401,
    );
  });
});

describe('refresh', () => {
  it('rotates the refresh token; the old one stops working', async () => {
    const { cookie } = await signIn(ghanaWorksUser());

    const res = await refresh(cookie).expect(200);
    expect(pair(cookieFrom(res, 'lumumba_rt')!)).not.toBe(cookie);

    const reused = await refresh(cookie).expect(401);
    expect(cookieFrom(reused, 'lumumba_rt')).toMatch(
      /Expires=Thu, 01 Jan 1970/,
    );
  });

  it('needs the cookie and passes the CSRF check', async () => {
    await request(http).post('/api/v1/auth/refresh').set(CSRF).expect(401);

    const { cookie } = await signIn(ghanaWorksUser());
    await request(http)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookie)
      .set('x-csrf-protection', '1')
      .expect(403);
    await request(http)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookie)
      .set('Origin', FRONTEND_URL)
      .expect(403);
  });

  it('keeps the session when GhanaWorks is busy or down (429, 5xx)', async () => {
    const { cookie } = await signIn(ghanaWorksUser());

    for (const status of [429, 503]) {
      ghanaWorks.failNext('/oauth/token', status);
      const res = await refresh(cookie).expect(503);
      expect(cookieFrom(res, 'lumumba_rt')).toBeUndefined(); // not cleared
    }
    // The same refresh token still works afterwards.
    await refresh(cookie).expect(200);
  });

  it('checks the user with GhanaWorks /auth/me and syncs the profile', async () => {
    const user = ghanaWorksUser({ name: 'Old Name' });
    const { cookie } = await signIn(user);

    ghanaWorks.changeUser(user.id, {
      name: 'Renamed In GhanaWorks',
      image_url: 'https://ghanaworks.test/pic/new.jpg',
    });
    const res = await refresh(cookie).expect(200);
    const profile = await me(res.body.data.accessToken).expect(200);
    expect(profile.body.data).toMatchObject({
      displayName: 'Renamed In GhanaWorks',
      avatarUrl: 'https://ghanaworks.test/pic/new.jpg',
    });
  });

  it('ends the session when GhanaWorks /auth/me rejects the user', async () => {
    const user = ghanaWorksUser();
    const { accessToken, cookie } = await signIn(user);
    ghanaWorks.rejectUser(user.id);

    const res = await refresh(cookie).expect(401);
    expect(cookieFrom(res, 'lumumba_rt')).toMatch(/Expires=Thu, 01 Jan 1970/);
    // Access tokens issued before stop working too.
    await me(accessToken).expect(401);
  });

  it('ends the session when the account is no longer an active user', async () => {
    const user = ghanaWorksUser();
    const { accessToken, cookie } = await signIn(user);
    ghanaWorks.changeUser(user.id, { status: 'suspended' });

    const res = await refresh(cookie).expect(401);
    expect(cookieFrom(res, 'lumumba_rt')).toMatch(/Expires=Thu, 01 Jan 1970/);
    await me(accessToken).expect(401);
  });

  it('keeps the new tokens when only /auth/me is briefly unavailable', async () => {
    const { cookie } = await signIn(ghanaWorksUser());
    ghanaWorks.failNext('/api/v1/auth/me', 503);

    const res = await refresh(cookie).expect(200);
    await me(res.body.data.accessToken).expect(200);
  });

  it('allows CORS with credentials from the frontend', async () => {
    const ok = await request(http)
      .options('/api/v1/auth/refresh')
      .set('Origin', FRONTEND_URL)
      .set('Access-Control-Request-Method', 'POST');
    expect(ok.headers['access-control-allow-origin']).toBe(FRONTEND_URL);
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
  });
});

describe('logout', () => {
  it('logs out of GhanaWorks, clears the cookie and kills the token at once', async () => {
    const user = ghanaWorksUser();
    const { accessToken, cookie } = await signIn(user);

    const res = await request(http)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(204);
    expect(cookieFrom(res, 'lumumba_rt')).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(ghanaWorks.logoutCalls).toContain(String(user.id));

    await me(accessToken).expect(401);
    await refresh(cookie).expect(401);
  });

  it('back-channel logout rejects tokens issued before it', async () => {
    const user = ghanaWorksUser();
    const { accessToken } = await signIn(user);
    await me(accessToken).expect(200);

    await request(http)
      .post('/api/v1/auth/backchannel-logout')
      .type('form')
      .send({ logout_token: await ghanaWorks.logoutToken(String(user.id)) })
      .expect(200);

    await me(accessToken).expect(401);
  });

  it('back-channel logout rejects invalid logout tokens', async () => {
    const user = ghanaWorksUser();
    const { accessToken } = await signIn(user);
    const sub = String(user.id);
    const otherKey = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    }).privateKey;
    const post = (logoutToken?: string) =>
      request(http)
        .post('/api/v1/auth/backchannel-logout')
        .type('form')
        .send(logoutToken ? { logout_token: logoutToken } : {});

    await post().expect(400);
    await post(await ghanaWorks.logoutToken(sub, {}, otherKey)).expect(401);
    await post(await ghanaWorks.logoutToken(sub, { aud: 'other' })).expect(401);
    await post(
      await ghanaWorks.logoutToken(sub, { iss: 'https://evil' }),
    ).expect(401);
    await post(await ghanaWorks.logoutToken(sub, { events: {} })).expect(401);

    await me(accessToken).expect(200);
  });
});

describe('API docs', () => {
  it('serves the OpenAPI spec with bearer auth except on public routes', async () => {
    const { body } = await request(http).get('/docs/json').expect(200);

    expect(body.security).toEqual([{ bearer: [] }]);
    expect(body.paths['/api/v1/auth/me'].get.security).toBeUndefined();
    expect(body.paths['/health'].get.security).toEqual([{}]);
    expect(body.paths['/api/v1/auth/refresh'].post.security).toEqual([
      { 'refresh-cookie': [], csrf: [] },
    ]);
    expect(body.paths['/api/v1/auth/callback']).toBeUndefined();
    expect(
      body.paths['/api/v1/auth/me'].get.responses['200'].content[
        'application/json'
      ].schema.properties.data,
    ).toEqual({ $ref: '#/components/schemas/ProfileResponseDto' });
  });

  it('lists this API as the server', async () => {
    const { body } = await request(http).get('/docs/json').expect(200);
    expect(body.servers).toEqual([
      { url: new URL(REDIRECT_URI).origin, description: expect.any(String) },
    ]);
  });

  it('gives every error example its own endpoint path and inputs', async () => {
    const { body } = await request(http).get('/docs/json').expect(200);
    const example = (path: string, method: string, status: string) =>
      body.paths[path][method].responses[status].content['application/json']
        .example;

    const loginError = example('/api/v1/auth/login', 'get', '400').error;
    expect(loginError.path).toBe('/api/v1/auth/login');
    // One of the endpoint's own inputs, not another endpoint's.
    expect(['prompt', 'return_to']).toContain(loginError.details[0].field);
    // A body field when the endpoint has no query or path parameters.
    expect(
      example('/api/v1/posts', 'post', '400').error.details[0].field,
    ).not.toBe('page');
    expect(example('/api/v1/auth/logout', 'post', '401').error.path).toBe(
      '/api/v1/auth/logout',
    );
    expect(
      example('/api/v1/users/{userId}/follow', 'post', '404').error.path,
    ).toBe('/api/v1/users/5001/follow');

    // No example points at another endpoint, and every one is described.
    for (const [path, item] of Object.entries(body.paths)) {
      for (const operation of Object.values(item as object)) {
        for (const response of Object.values(
          (operation as { responses?: object }).responses ?? {},
        )) {
          const error = (
            response as {
              content?: Record<string, { example?: { error?: object } }>;
            }
          ).content?.['application/json']?.example?.error as
            { path: string } | undefined;
          if (!error) continue;
          const pattern = new RegExp(
            `^${path.replace(/\{[^}]+\}/g, '[^/]+')}$`,
          );
          expect(error.path).toMatch(pattern);
          expect((response as { description: string }).description).not.toBe(
            '',
          );
        }
      }
    }
  });
});

describe('follow', () => {
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  it('follows, lists, counts and unfollows (idempotently)', async () => {
    const alice = ghanaWorksUser();
    const bob = ghanaWorksUser();
    const { accessToken: aliceToken } = await signIn(alice);
    await signIn(bob);
    const bobUrl = `/api/v1/users/${bob.id}`;

    for (let i = 0; i < 2; i++) {
      const res = await request(http)
        .post(`${bobUrl}/follow`)
        .set(as(aliceToken))
        .expect(200);
      expect(res.body.data).toMatchObject({
        followerId: String(alice.id),
        followingId: String(bob.id),
      });
    }

    const followers = await request(http)
      .get(`${bobUrl}/followers`)
      .set(as(aliceToken))
      .expect(200);
    expect(followers.body.data).toHaveLength(1);
    expect(followers.body.data[0]).toMatchObject({
      user: { userId: String(alice.id), displayName: alice.name },
      isFollowing: false,
      isMe: true,
    });
    expect(followers.body.meta).toEqual({
      limit: expect.any(Number),
      nextCursor: null,
      hasMore: false,
    });

    const stats = await request(http)
      .get(`${bobUrl}/follow-stats`)
      .set(as(aliceToken))
      .expect(200);
    expect(stats.body.data).toEqual({
      followersCount: 1,
      followingCount: 0,
      isFollowing: true,
      isFollowedBy: false,
    });

    await request(http)
      .delete(`${bobUrl}/follow`)
      .set(as(aliceToken))
      .expect(204);
    await request(http)
      .delete(`${bobUrl}/follow`)
      .set(as(aliceToken))
      .expect(204);
    const after = await request(http)
      .get(`/api/v1/users/${alice.id}/following`)
      .set(as(aliceToken))
      .expect(200);
    expect(after.body.data).toHaveLength(0);
  });

  it('pages followers with cursors, newest first, without duplicates', async () => {
    const star = ghanaWorksUser();
    const { accessToken: starToken } = await signIn(star);
    const fans = Array.from({ length: 5 }, () => ghanaWorksUser());
    for (const fan of fans) {
      const { accessToken } = await signIn(fan);
      await request(http)
        .post(`/api/v1/users/${star.id}/follow`)
        .set(as(accessToken))
        .expect(200);
    }
    const page = (cursor?: string) =>
      request(http)
        .get(`/api/v1/users/${star.id}/followers`)
        .query({ limit: 2, ...(cursor ? { cursor } : {}) })
        .set(as(starToken))
        .expect(200);

    const first = await page();
    expect(first.body.meta).toMatchObject({ limit: 2, hasMore: true });

    // Someone new follows mid-scroll: with page numbers everyone would shift
    // and page 2 would repeat a fan. Cursors continue where they left off.
    const late = ghanaWorksUser();
    const { accessToken: lateToken } = await signIn(late);
    await request(http)
      .post(`/api/v1/users/${star.id}/follow`)
      .set(as(lateToken))
      .expect(200);

    const seen = first.body.data.map(
      (item: { user: { userId: string } }) => item.user.userId,
    );
    let cursor: string | null = first.body.meta.nextCursor;
    while (cursor) {
      const next = await page(cursor);
      seen.push(
        ...next.body.data.map(
          (item: { user: { userId: string } }) => item.user.userId,
        ),
      );
      cursor = next.body.meta.nextCursor;
    }
    // All five original fans, newest first, each once; the late one is
    // only on a fresh first page.
    expect(seen).toEqual(fans.map((fan) => String(fan.id)).reverse());

    await request(http)
      .get(`/api/v1/users/${star.id}/followers`)
      .query({ cursor: 'forged' })
      .set(as(starToken))
      .expect(400);
  });

  it('rejects self-follows, unknown users and blocked users', async () => {
    const alice = ghanaWorksUser();
    const bob = ghanaWorksUser();
    const { accessToken } = await signIn(alice);
    await signIn(bob);

    await request(http)
      .post(`/api/v1/users/${alice.id}/follow`)
      .set(as(accessToken))
      .expect(400);
    await request(http)
      .post('/api/v1/users/no-such-user/follow')
      .set(as(accessToken))
      .expect(404);

    await connection.collection('blocks').insertOne({
      blockerId: String(bob.id),
      blockedId: String(alice.id),
      createdAt: new Date(),
    });
    await request(http)
      .post(`/api/v1/users/${bob.id}/follow`)
      .set(as(accessToken))
      .expect(403);
  });
});
