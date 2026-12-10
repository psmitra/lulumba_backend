import { AppLogger } from '@common/logger/logger.service.js';
import {
  GhanaWorksClient,
  GhanaWorksError,
} from '@modules/auth/ghanaworks/ghanaworks.client.js';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { CountryDto } from '../dto/country.dto.js';

/** The list hardly ever changes. */
export const COUNTRIES_TTL_MS = 60 * 60 * 1000;
/** How long to keep serving an old list before asking GhanaWorks again. */
export const COUNTRIES_RETRY_MS = 60 * 1000;

/**
 * GhanaWorks' country list, kept in memory. When GhanaWorks can't answer,
 * the last list it gave is served instead.
 */
@Injectable()
export class CountriesService {
  private cache?: { countries: CountryDto[]; expires: number };
  /** A request to GhanaWorks in progress, shared by concurrent callers. */
  private loading?: Promise<CountryDto[]>;

  constructor(
    private readonly ghanaWorks: GhanaWorksClient,
    private readonly logger: AppLogger,
  ) {}

  list(): Promise<CountryDto[]> {
    if (this.cache && this.cache.expires > Date.now()) {
      return Promise.resolve(this.cache.countries);
    }
    this.loading ??= this.load().finally(() => {
      this.loading = undefined;
    });
    return this.loading;
  }

  private async load(): Promise<CountryDto[]> {
    try {
      const countries = (await this.ghanaWorks.countries()).map((country) =>
        CountryDto.fromGhanaWorks(country),
      );
      this.cache = { countries, expires: Date.now() + COUNTRIES_TTL_MS };
      return countries;
    } catch (error) {
      if (!(error instanceof GhanaWorksError)) throw error;
      this.logger.warn(
        `Country list failed: ${error.message}`,
        CountriesService.name,
      );
      if (!this.cache) {
        throw new ServiceUnavailableException(
          'The country list is unavailable right now, please try again later',
        );
      }
      this.cache.expires = Date.now() + COUNTRIES_RETRY_MS;
      return this.cache.countries;
    }
  }
}
