import request from 'supertest';
import { FRONTEND_URL, startTestApp } from './utils/test-app.js';
import type { TestApp } from './utils/test-app.js';

// APP_ENV=production: only FRONTEND_URL may use the API. Production also
// requires HTTPS, so requests come "through a proxy" that says https.
const LOCAL = 'http://localhost:5173';
const HTTPS = { 'X-Forwarded-Proto': 'https' };

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp('lulumba_auth_origins_production_e2e', {
    APP_ENV: 'production',
    TRUST_PROXY_HOPS: '1',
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

async function signIn(returnTo?: string) {
  const login = await request(t.http)
    .get('/api/v1/auth/login')
    .set(HTTPS)
    .query(returnTo ? { return_to: returnTo } : {})
    .expect(302);
  const location = new URL(login.headers.location as string);
  const code = t.ghanaWorks.issueCode(
    t.newUser(),
    location.searchParams.get('code_challenge')!,
  );
  return request(t.http)
    .get('/api/v1/auth/callback')
    .set(HTTPS)
    .query({ code, state: location.searchParams.get('state') })
    .set('Cookie', pair(cookieFrom(login, 'lulumba_oauth')!))
    .expect(302);
}

describe('origins in production', () => {
  it('keeps the refresh cookie SameSite=Strict', async () => {
    const callback = await signIn();
    expect(callback.headers.location).toBe(`${FRONTEND_URL}/`);
    expect(cookieFrom(callback, 'lulumba_rt')).toMatch(/SameSite=Strict/);
  });

  it('allows CORS only from FRONTEND_URL', async () => {
    const preflight = (origin: string) =>
      request(t.http)
        .options('/api/v1/auth/refresh')
        .set(HTTPS)
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'POST');

    const ok = await preflight(FRONTEND_URL);
    expect(ok.headers['access-control-allow-origin']).toBe(FRONTEND_URL);
    for (const other of [LOCAL, 'https://evil.example']) {
      const res = await preflight(other);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  it('refreshes only from FRONTEND_URL', async () => {
    const cookie = pair(cookieFrom(await signIn(), 'lulumba_rt')!);
    await request(t.http)
      .post('/api/v1/auth/refresh')
      .set(HTTPS)
      .set({ Origin: LOCAL, 'x-csrf-protection': '1' })
      .set('Cookie', cookie)
      .expect(403);
    await request(t.http)
      .post('/api/v1/auth/refresh')
      .set(HTTPS)
      .set({ Origin: FRONTEND_URL, 'x-csrf-protection': '1' })
      .set('Cookie', cookie)
      .expect(200);
  });

  it('accepts return_to only on FRONTEND_URL (no open redirect)', async () => {
    const callback = await signIn(`${FRONTEND_URL}/feed`);
    expect(callback.headers.location).toBe(`${FRONTEND_URL}/feed`);

    for (const bad of [`${LOCAL}/`, 'https://evil.example/']) {
      await request(t.http)
        .get('/api/v1/auth/login')
        .set(HTTPS)
        .query({ return_to: bad })
        .expect(400);
    }
  });
});
