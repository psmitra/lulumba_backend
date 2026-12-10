import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { CLIENT_ID, LOGIN_CLIENT_ID } from './utils/fake-ghanaworks.js';
import { FRONTEND_URL, startTestApp } from './utils/test-app.js';
import type { TestApp } from './utils/test-app.js';

const CSRF = { Origin: FRONTEND_URL, 'x-csrf-protection': '1' };

let t: TestApp;
let lastEmail = 0;

beforeAll(async () => {
  t = await startTestApp('lulumba_auth_password_e2e');
}, 120_000);

afterAll(async () => {
  await t.stop();
});

/** A GhanaWorks account with a password; returns its sign-in details. */
function account(overrides: Parameters<TestApp['newUser']>[0] = {}) {
  lastEmail += 1;
  const user = t.newUser(overrides);
  const email = `user${lastEmail}@example.test`;
  t.ghanaWorks.addAccount(user, email, 'secret-pass-1');
  return { user, email, password: 'secret-pass-1' };
}

function passwordLogin(email: string, password: string) {
  return request(t.http)
    .post('/api/v1/auth/password-login')
    .set(CSRF)
    .send({ email, password });
}

function setCookies(res: request.Response): string[] {
  return ([] as string[]).concat(res.headers['set-cookie'] ?? []);
}

function cookie(res: request.Response, name: string): string | undefined {
  return setCookies(res).find((value) => value.startsWith(`${name}=`));
}

function cookiePair(res: request.Response, name: string): string {
  const value = cookie(res, name);
  if (!value) throw new Error(`No ${name} cookie in response`);
  return value.split(';')[0]!;
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** Pretends the last GhanaWorks check of the user's sessions was long ago. */
async function expireChecks(userId: number) {
  await t.connection
    .collection('login_sessions')
    .updateMany(
      { externalUserId: String(userId) },
      { $set: { checkedAt: new Date(Date.now() - 10 * 60_000) } },
    );
}

describe('POST /auth/password-login', () => {
  it('signs in, sets the session cookie and returns a working token', async () => {
    const { user, email, password } = account({ name: 'Ama Mensah' });

    const res = await passwordLogin(email, password).expect(200);

    expect(res.body.data.accessToken).toEqual(expect.any(String));
    expect(res.body.data.expiresIn).toBeGreaterThan(29 * 24 * 60 * 60);
    const session = cookie(res, 'lumumba_session')!;
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/Path=\/api\/v1\/auth/);
    expect(session).toMatch(/Secure/i);
    // Replaces a GhanaWorks (refresh token) session in the same browser.
    expect(cookie(res, 'lumumba_rt')).toMatch(/Expires=Thu, 01 Jan 1970/);

    const me = await request(t.http)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${res.body.data.accessToken}`)
      .expect(200);
    expect(me.body.data).toMatchObject({
      externalUserId: String(user.id),
      displayName: 'Ama Mensah',
    });
  });

  it('rejects a wrong password', async () => {
    const { email } = account();
    const res = await passwordLogin(email, 'wrong-password').expect(401);
    expect(res.body.message).toBe('Invalid email or password');
    expect(cookie(res, 'lumumba_session')).toBeUndefined();
  });

  it('rejects an inactive account', async () => {
    const { email, password } = account({ status: 'inactive' });
    const res = await passwordLogin(email, password).expect(401);
    expect(res.body.message).toBe('This account is inactive');
  });

  it('needs the CSRF header and an allowed origin', async () => {
    const { email, password } = account();
    await request(t.http)
      .post('/api/v1/auth/password-login')
      .send({ email, password })
      .expect(403);
  });

  it('validates the body before calling GhanaWorks', async () => {
    const res = await request(t.http)
      .post('/api/v1/auth/password-login')
      .set(CSRF)
      .send({ email: 'not-an-email', password: '' })
      .expect(400);
    expect(res.body.message).toBe('Validation failed');
  });

  it('answers 503 when GhanaWorks is down', async () => {
    const { email, password } = account();
    t.ghanaWorks.failNext('/api/v1/auth/login', 503);
    await passwordLogin(email, password).expect(503);
  });

  it('passes on GhanaWorks rate limiting', async () => {
    const { email, password } = account();
    t.ghanaWorks.failNext('/api/v1/auth/login', 429);
    await passwordLogin(email, password).expect(429);
  });
});

describe('password sessions', () => {
  it('POST /auth/refresh hands the token back after checking it', async () => {
    const { email, password } = account();
    const login = await passwordLogin(email, password).expect(200);

    const refreshed = await request(t.http)
      .post('/api/v1/auth/refresh')
      .set(CSRF)
      .set('Cookie', cookiePair(login, 'lumumba_session'))
      .expect(200);

    expect(refreshed.body.data.accessToken).toBe(login.body.data.accessToken);
    expect(refreshed.body.data.expiresIn).toBeGreaterThan(0);
  });

  it('POST /auth/refresh ends the session after a logout elsewhere', async () => {
    const { user, email, password } = account();
    const login = await passwordLogin(email, password).expect(200);
    t.ghanaWorks.revokeUser(user.id);

    const res = await request(t.http)
      .post('/api/v1/auth/refresh')
      .set(CSRF)
      .set('Cookie', cookiePair(login, 'lumumba_session'))
      .expect(401);

    expect(cookie(res, 'lumumba_session')).toMatch(/Expires=Thu, 01 Jan 1970/);
    await request(t.http)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.data.accessToken}`)
      .expect(401);
  });

  it('notices a logout elsewhere once the recheck interval has passed', async () => {
    const { user, email, password } = account();
    const login = await passwordLogin(email, password).expect(200);
    const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };
    t.ghanaWorks.revokeUser(user.id);

    // Checked at sign-in, so not asked again yet.
    await request(t.http).get('/api/v1/auth/me').set(auth).expect(200);

    await expireChecks(user.id);
    await request(t.http).get('/api/v1/auth/me').set(auth).expect(401);
  });

  it('keeps the session when GhanaWorks cannot answer the recheck', async () => {
    const { user, email, password } = account();
    const login = await passwordLogin(email, password).expect(200);
    const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };
    await expireChecks(user.id);

    t.ghanaWorks.failNext('/api/v1/auth/me', 503);
    await request(t.http).get('/api/v1/auth/me').set(auth).expect(200);
  });

  it('rejects login tokens that were not issued through this app', async () => {
    const { user } = account();
    await t.signIn(user); // so the profile exists
    const foreign = await t.ghanaWorks.sign({
      aud: LOGIN_CLIENT_ID,
      sub: String(user.id),
    });

    await request(t.http)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${foreign}`)
      .expect(401);
  });

  it("rejects another portal's OAuth tokens", async () => {
    const { user } = account();
    await t.signIn(user);
    const otherPortal = await t.ghanaWorks.sign({
      aud: '77',
      sub: String(user.id),
    });

    await request(t.http)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${otherPortal}`)
      .expect(401);
  });

  it('still accepts tokens from our own OAuth client', async () => {
    const token = await t.signIn(t.newUser());
    await request(t.http)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(CLIENT_ID).not.toBe(LOGIN_CLIENT_ID);
  });

  it('POST /auth/logout signs out here and in GhanaWorks', async () => {
    const { user, email, password } = account();
    const login = await passwordLogin(email, password).expect(200);
    const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };

    const res = await request(t.http)
      .post('/api/v1/auth/logout')
      .set(auth)
      .expect(204);

    expect(t.ghanaWorks.logoutCalls).toContain(String(user.id));
    expect(cookie(res, 'lumumba_session')).toMatch(/Expires=Thu, 01 Jan 1970/);
    await request(t.http).get('/api/v1/auth/me').set(auth).expect(401);
    expect(
      await t.connection
        .collection('login_sessions')
        .countDocuments({ externalUserId: String(user.id) }),
    ).toBe(0);
  });

  it('a back-channel logout ends password sessions too', async () => {
    const { user, email, password } = account();
    const login = await passwordLogin(email, password).expect(200);

    await request(t.http)
      .post('/api/v1/auth/backchannel-logout')
      .type('form')
      .send({ logout_token: await t.ghanaWorks.logoutToken(String(user.id)) })
      .expect(200);

    await request(t.http)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${login.body.data.accessToken}`)
      .expect(401);
  });
});

describe('POST /auth/signup', () => {
  function signup(overrides: Record<string, unknown> = {}) {
    lastEmail += 1;
    return request(t.http)
      .post('/api/v1/auth/signup')
      .set(CSRF)
      .send({
        firstName: 'Kofi',
        lastName: 'Boateng',
        email: `new${lastEmail}-${randomUUID().slice(0, 8)}@example.test`,
        phone: '233201234567',
        countryId: 1,
        password: 'secret-pass-1',
        ...overrides,
      });
  }

  it('creates the GhanaWorks account and signs it in', async () => {
    const res = await signup().expect(201);

    expect(res.body.data).toEqual({
      signedIn: true,
      accessToken: expect.any(String),
      expiresIn: expect.any(Number),
    });
    expect(cookie(res, 'lumumba_session')).toBeDefined();
    expect(t.ghanaWorks.createdUsers.at(-1)).toMatchObject({
      fname: 'Kofi',
      lname: 'Boateng',
      phone: '233201234567',
      country: 1,
      password: 'secret-pass-1',
      password_confirmation: 'secret-pass-1',
    });

    const me = await request(t.http)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${res.body.data.accessToken}`)
      .expect(200);
    expect(me.body.data.displayName).toBe('Kofi Boateng');
  });

  it('sends a profile picture along (multipart)', async () => {
    const form = (image: Buffer) =>
      request(t.http)
        .post('/api/v1/auth/signup')
        .set(CSRF)
        .field('firstName', 'Esi')
        .field('lastName', 'Owusu')
        .field(
          'email',
          `picture${t.ghanaWorks.createdUsers.length}@example.test`,
        )
        .field('phone', '233201234567')
        .field('countryId', '1')
        .field('password', 'secret-pass-1')
        .attach('image', image, 'me.png');

    const created = t.ghanaWorks.createdUsers.length;
    await form(Buffer.from('not a picture')).expect(415);
    expect(t.ghanaWorks.createdUsers).toHaveLength(created);

    const res = await form(PNG).expect(201);
    expect(res.body.data.signedIn).toBe(true);
    expect(t.ghanaWorks.createdUsers.at(-1)).toMatchObject({
      fname: 'Esi',
      country: '1',
    });
    expect(t.ghanaWorks.pictures.at(-1)!.data.equals(PNG)).toBe(true);
    const me = await request(t.http)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${res.body.data.accessToken}`)
      .expect(200);
    expect(me.body.data.avatarUrl).toMatch(/\/pic\/upload-\d+\.jpg$/);
  });

  it('reuses the server-to-server token', async () => {
    await signup().expect(201);
    const issued = t.ghanaWorks.serverTokensIssued;
    await signup().expect(201);
    expect(t.ghanaWorks.serverTokensIssued).toBe(issued);
  });

  it("returns GhanaWorks' field errors with our field names", async () => {
    const first = await signup().expect(201);
    const email = t.ghanaWorks.createdUsers.at(-1)!.email as string;
    expect(first.body.data.signedIn).toBe(true);

    const res = await signup({ email }).expect(400);

    expect(res.body.error.details).toEqual([
      { field: 'email', message: 'The email has already been taken.' },
    ]);
  });

  it('validates the body before calling GhanaWorks', async () => {
    const before = t.ghanaWorks.createdUsers.length;
    await signup({ phone: '12ab', password: 'short' }).expect(400);
    expect(t.ghanaWorks.createdUsers.length).toBe(before);
  });

  it('reports signedIn: false when the account is created but sign-in fails', async () => {
    t.ghanaWorks.failNext('/api/v1/auth/login', 503);
    const res = await signup().expect(201);
    expect(res.body.data).toEqual({ signedIn: false });
    expect(cookie(res, 'lumumba_session')).toBeUndefined();
  });

  it('answers 503 when GhanaWorks refuses our client, and gets a new token next time', async () => {
    const issued = t.ghanaWorks.serverTokensIssued;
    t.ghanaWorks.failNext('/api/v1/users', 401, {
      message: 'Unauthenticated.',
    });
    await signup().expect(503);

    await signup().expect(201);
    expect(t.ghanaWorks.serverTokensIssued).toBe(issued + 1);
  });

  it('needs the CSRF header and an allowed origin', async () => {
    await request(t.http)
      .post('/api/v1/auth/signup')
      .send({
        firstName: 'A',
        lastName: 'B',
        email: 'csrf@example.test',
        phone: '233201234567',
        countryId: 1,
        password: 'secret-pass-1',
      })
      .expect(403);
  });
});

describe('GET/PATCH /auth/account', () => {
  async function signedIn() {
    const { user, email, password } = account({
      first_name: 'Ama',
      last_name: 'Mensah',
      name: 'Ama Mensah',
      email: undefined,
      phone: '233201234567',
      country_id: 1,
    });
    const login = await passwordLogin(email, password).expect(200);
    return {
      user,
      auth: { Authorization: `Bearer ${login.body.data.accessToken}` },
    };
  }

  it('shows the GhanaWorks account', async () => {
    const { user, auth } = await signedIn();
    const res = await request(t.http)
      .get('/api/v1/auth/account')
      .set(auth)
      .expect(200);
    expect(res.body.data).toMatchObject({
      id: String(user.id),
      firstName: 'Ama',
      lastName: 'Mensah',
      phone: '233201234567',
      countryId: 1,
    });
  });

  it('syncs a picture changed, then removed, in GhanaWorks', async () => {
    const { user, auth } = await signedIn();
    const avatar = async () => {
      const shown = await request(t.http)
        .get('/api/v1/auth/account')
        .set(auth)
        .expect(200);
      const me = await request(t.http)
        .get('/api/v1/auth/me')
        .set(auth)
        .expect(200);
      expect(me.body.data.avatarUrl).toBe(shown.body.data.imageUrl);
      return me.body.data.avatarUrl as string | null;
    };

    const picture = 'https://ghanaworks.test/pic/new.jpg';
    t.ghanaWorks.changeUser(user.id, { image_url: picture });
    expect(await avatar()).toBe(picture);

    t.ghanaWorks.changeUser(user.id, { image_url: null });
    expect(await avatar()).toBeNull();
  });

  it('saves changes in GhanaWorks and syncs the display name', async () => {
    const { auth } = await signedIn();

    const res = await request(t.http)
      .patch('/api/v1/auth/account')
      .set(auth)
      .send({ firstName: 'Abena', streetAddress: '12 Ring Road' })
      .expect(200);

    expect(res.body.data).toMatchObject({
      firstName: 'Abena',
      name: 'Abena Mensah',
      streetAddress: '12 Ring Road',
    });
    const me = await request(t.http)
      .get('/api/v1/auth/me')
      .set(auth)
      .expect(200);
    expect(me.body.data.displayName).toBe('Abena Mensah');
  });

  it("returns GhanaWorks' field errors with our field names", async () => {
    const { auth } = await signedIn();
    t.ghanaWorks.failNext('/api/v1/auth/me', 422, {
      message: 'The selected state id is invalid.',
      errors: { state_id: ['The selected state id is invalid.'] },
    });

    const res = await request(t.http)
      .patch('/api/v1/auth/account')
      .set(auth)
      .send({ stateId: 999 })
      .expect(400);

    expect(res.body.error.details).toEqual([
      { field: 'stateId', message: 'The selected state id is invalid.' },
    ]);
  });

  it('asks to sign in again when the token lacks profile.write', async () => {
    const { auth } = await signedIn();
    t.ghanaWorks.failNext('/api/v1/auth/me', 403, {
      message: 'Invalid scope(s) provided.',
    });

    const res = await request(t.http)
      .patch('/api/v1/auth/account')
      .set(auth)
      .send({ firstName: 'X' })
      .expect(403);
    expect(res.body.message).toMatch(/sign in again/);
  });

  it('rejects unknown fields', async () => {
    const { auth } = await signedIn();
    await request(t.http)
      .patch('/api/v1/auth/account')
      .set(auth)
      .send({ email: 'new@example.test' })
      .expect(400);
  });
});

describe('POST/DELETE /auth/account/image', () => {
  async function signedIn() {
    const { email, password } = account();
    const login = await passwordLogin(email, password).expect(200);
    return { Authorization: `Bearer ${login.body.data.accessToken}` };
  }

  function upload(auth: Record<string, string>, file: Buffer, name: string) {
    return request(t.http)
      .post('/api/v1/auth/account/image')
      .set(auth)
      .attach('image', file, name);
  }

  async function avatar(auth: Record<string, string>) {
    const me = await request(t.http)
      .get('/api/v1/auth/me')
      .set(auth)
      .expect(200);
    return me.body.data.avatarUrl as string | null;
  }

  it('sets, changes and removes the picture, in GhanaWorks and on the profile', async () => {
    const auth = await signedIn();

    // The type comes from the bytes, not from the name.
    const first = await upload(auth, PNG, 'photo.jpg').expect(200);
    const sent = t.ghanaWorks.pictures.at(-1)!;
    expect(sent).toMatchObject({ name: 'picture.png', type: 'image/png' });
    expect(sent.data.equals(PNG)).toBe(true);
    expect(first.body.data.imageUrl).toMatch(/\/pic\/upload-\d+\.jpg$/);
    expect(await avatar(auth)).toBe(first.body.data.imageUrl);

    const second = await upload(auth, PNG, 'photo.png').expect(200);
    expect(second.body.data.imageUrl).not.toBe(first.body.data.imageUrl);
    expect(await avatar(auth)).toBe(second.body.data.imageUrl);

    const removed = await request(t.http)
      .delete('/api/v1/auth/account/image')
      .set(auth)
      .expect(200);
    expect(removed.body.data.imageUrl).toBeNull();
    expect(await avatar(auth)).toBeNull();
  });

  it('rejects a missing, wrong or oversized file without calling GhanaWorks', async () => {
    const auth = await signedIn();
    const before = t.ghanaWorks.pictures.length;

    await request(t.http)
      .post('/api/v1/auth/account/image')
      .set(auth)
      .expect(400);
    await upload(auth, Buffer.from('%PDF-1.4 not a picture'), 'a.png').expect(
      415,
    );
    await upload(auth, Buffer.alloc(10 * 1024 * 1024 + 1), 'a.png').expect(413);
    expect(t.ghanaWorks.pictures).toHaveLength(before);
  });

  it("returns GhanaWorks' reason when it refuses the picture", async () => {
    const auth = await signedIn();
    const message = 'The image field has invalid image dimensions.';
    t.ghanaWorks.failNext('/api/v1/auth/me', 422, {
      message,
      errors: { image: [message] },
    });

    const res = await upload(auth, PNG, 'a.png').expect(400);
    expect(res.body.error.details).toEqual([{ field: 'image', message }]);
  });

  it.each([
    [401, 401],
    [403, 403],
    [413, 413],
    [500, 503],
  ])('answers a GhanaWorks %i with %i', async (theirs, ours) => {
    const auth = await signedIn();
    t.ghanaWorks.failNext('/api/v1/auth/me', theirs);
    await upload(auth, PNG, 'a.png').expect(ours);
  });

  it('needs a signed-in user', async () => {
    await request(t.http).post('/api/v1/auth/account/image').expect(401);
    await request(t.http).delete('/api/v1/auth/account/image').expect(401);
  });
});
