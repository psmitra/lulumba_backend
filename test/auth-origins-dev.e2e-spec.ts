import request from 'supertest';
import { FRONTEND_URL, startTestApp } from './utils/test-app.js';
import type { TestApp } from './utils/test-app.js';

// Outside production (here APP_ENV=staging; development and test behave the
// same) any origin may use the API: e.g. a React app on a laptop against a
// hosted staging server.
const LOCAL = 'http://localhost:5173';

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp('lulumba_auth_origins_dev_e2e', {
    APP_ENV: 'staging',
  });
}, 120_000);

afterAll(async () => {
  await t?.stop();
});

function cookieFrom(res: request.Response, name: string): string | undefined {
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  return cookies.find((value) => value.startsWith(`${name}=`));
}
const pair = (setCookie: string) => setCookie.split(';')[0]!;

/** /auth/login (with return_to), GhanaWorks, then the callback. */
async function signInFrom(returnTo?: string) {
  const login = await request(t.http)
    .get('/api/v1/auth/login')
    .query(returnTo ? { return_to: returnTo } : {})
    .expect(302);
  const location = new URL(login.headers.location as string);
  const code = t.ghanaWorks.issueCode(
    t.newUser(),
    location.searchParams.get('code_challenge')!,
  );
  return request(t.http)
    .get('/api/v1/auth/callback')
    .query({ code, state: location.searchParams.get('state') })
    .set('Cookie', pair(cookieFrom(login, 'lulumba_oauth')!))
    .expect(302);
}

describe('origins outside production', () => {
  it('signs in from localhost and lands back there', async () => {
    const callback = await signInFrom(`${LOCAL}/feed?tab=videos`);
    expect(callback.headers.location).toBe(`${LOCAL}/feed?tab=videos`);

    // Cross-site cookie, still HttpOnly and Secure.
    const refreshCookie = cookieFrom(callback, 'lulumba_rt')!;
    expect(refreshCookie).toMatch(/SameSite=None/);
    expect(refreshCookie).toMatch(/Secure/);
    expect(refreshCookie).toMatch(/HttpOnly/);

    const refreshed = await request(t.http)
      .post('/api/v1/auth/refresh')
      .set({ Origin: LOCAL, 'x-csrf-protection': '1' })
      .set('Cookie', pair(refreshCookie))
      .expect(200);
    expect(refreshed.headers['access-control-allow-origin']).toBe(LOCAL);
    expect(refreshed.headers['access-control-allow-credentials']).toBe('true');
  });

  it('sends login errors back to the return_to page', async () => {
    const login = await request(t.http)
      .get('/api/v1/auth/login')
      .query({ return_to: LOCAL })
      .expect(302);
    const callback = await request(t.http)
      .get('/api/v1/auth/callback')
      .query({ error: 'access_denied', state: 'x' })
      .set('Cookie', pair(cookieFrom(login, 'lulumba_oauth')!))
      .expect(302);
    expect(callback.headers.location).toBe(
      `${LOCAL}/?auth_error=access_denied`,
    );
  });

  it('still defaults to FRONTEND_URL', async () => {
    const callback = await signInFrom();
    expect(callback.headers.location).toBe(`${FRONTEND_URL}/`);
  });

  it('allows CORS with credentials from any origin', async () => {
    for (const origin of [
      LOCAL,
      'https://staging.example.test',
      FRONTEND_URL,
    ]) {
      const res = await request(t.http)
        .options('/api/v1/auth/refresh')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'POST');
      // Reflected, never `*` (browsers refuse `*` with credentials).
      expect(res.headers['access-control-allow-origin']).toBe(origin);
      expect(res.headers['access-control-allow-credentials']).toBe('true');
    }
  });

  it('only accepts absolute http(s) URLs as return_to', async () => {
    for (const bad of ['javascript:alert(1)', '//evil.example', 'not a url']) {
      await request(t.http)
        .get('/api/v1/auth/login')
        .query({ return_to: bad })
        .expect(400);
    }
  });

  it('still needs an Origin and the CSRF header on /auth/refresh', async () => {
    const cookie = pair(cookieFrom(await signInFrom(LOCAL), 'lulumba_rt')!);
    await request(t.http)
      .post('/api/v1/auth/refresh')
      .set('x-csrf-protection', '1')
      .set('Cookie', cookie)
      .expect(403);
    await request(t.http)
      .post('/api/v1/auth/refresh')
      .set('Origin', LOCAL)
      .set('Cookie', cookie)
      .expect(403);
  });
});
