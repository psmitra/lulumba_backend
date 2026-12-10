import request from 'supertest';
import { startTestApp, type TestApp } from './utils/test-app.js';

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp('lulumba_countries_e2e');
}, 120_000);

afterAll(async () => {
  await t?.stop();
});

const list = () => request(t.http).get('/api/v1/countries');

describe('GET /countries', () => {
  it('answers 503 while GhanaWorks is down and there is no list yet', async () => {
    t.ghanaWorks.failNext('/api/v1/countries', 503);
    await list().expect(503);
  });

  it("lists GhanaWorks' countries without signing in, asking it only once", async () => {
    const res = await list().expect(200);
    expect(res.body.data).toEqual([
      {
        id: 21,
        name: 'Ghana',
        isoCode: 'GH',
        currency: 'GHS',
        logoUrl: 'https://ghanaworks.test/assets/country-logo/ghana.png',
        flagWebpUrl: 'https://ghanaworks.test/assets/flag-webp/ghana-flag.webp',
        flagGifUrl: 'https://ghanaworks.test/assets/flag-gif/ghana-flag.gif',
        flagSmallGifUrl:
          'https://ghanaworks.test/assets/flag-small/ghana-flag.gif',
        anthemUrl:
          'https://ghanaworks.test/assets/national-anthem/ghana-flag.mp3',
      },
      {
        id: 2,
        name: 'Atlantis',
        isoCode: null,
        currency: null,
        logoUrl: null,
        flagWebpUrl: null,
        flagGifUrl: null,
        flagSmallGifUrl: null,
        anthemUrl: null,
      },
    ]);

    const again = await list().expect(200);
    expect(again.body.data).toEqual(res.body.data);
    expect(t.ghanaWorks.countryRequests).toBe(1);
  });
});
