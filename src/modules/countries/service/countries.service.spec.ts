import type { AppLogger } from '@common/logger/logger.service.js';
import { GhanaWorksError } from '@modules/auth/ghanaworks/ghanaworks.client.js';
import type { GhanaWorksClient } from '@modules/auth/ghanaworks/ghanaworks.client.js';
import { ServiceUnavailableException } from '@nestjs/common';
import {
  COUNTRIES_RETRY_MS,
  COUNTRIES_TTL_MS,
  CountriesService,
} from './countries.service.js';

describe('CountriesService', () => {
  const countries = vi.fn<GhanaWorksClient['countries']>();
  let service: CountriesService;

  beforeEach(() => {
    vi.useFakeTimers();
    countries.mockReset().mockResolvedValue([{ id: 1, name: 'Ghana' }]);
    service = new CountriesService(
      { countries } as unknown as GhanaWorksClient,
      { warn: vi.fn() } as unknown as AppLogger,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const down = () =>
    countries.mockRejectedValue(new GhanaWorksError(503, '/api/v1/countries'));

  it('asks GhanaWorks once an hour, and once for concurrent callers', async () => {
    const [first, second] = await Promise.all([service.list(), service.list()]);
    expect(first).toBe(second);
    await service.list();
    expect(countries).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(COUNTRIES_TTL_MS);
    await service.list();
    expect(countries).toHaveBeenCalledTimes(2);
  });

  it('serves the last list while GhanaWorks is down, retrying each minute', async () => {
    const before = await service.list();
    vi.advanceTimersByTime(COUNTRIES_TTL_MS);
    down();

    expect(await service.list()).toEqual(before);
    expect(await service.list()).toEqual(before);
    expect(countries).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(COUNTRIES_RETRY_MS);
    await service.list();
    expect(countries).toHaveBeenCalledTimes(3);
  });

  it('answers 503 when there is no list yet, and tries again next time', async () => {
    down();
    await expect(service.list()).rejects.toThrow(ServiceUnavailableException);

    countries.mockResolvedValue([{ id: 1, name: 'Ghana' }]);
    expect(await service.list()).toHaveLength(1);
  });
});
