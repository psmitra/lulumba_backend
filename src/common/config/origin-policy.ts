import { Environment } from '../enums/environment.enum.js';
import type { EnvironmentVariables } from './env.validation.js';

/**
 * Which frontends may use this API (CORS, the /auth/refresh origin check
 * and /auth/login?return_to=).
 *
 * - APP_ENV=production: only FRONTEND_URL's origin.
 * - Any other APP_ENV (development, test, staging): every origin, so a
 *   frontend on a laptop (e.g. http://localhost:5173) can use a hosted dev
 *   server. The refresh cookie is then SameSite=None so it reaches them.
 *
 * Outside production any website can therefore use a signed-in user's
 * session on that server: never point real users at a non-production API.
 */
export class OriginPolicy {
  readonly allowsAnyOrigin: boolean;
  readonly frontendOrigin: string;

  constructor(env: Pick<EnvironmentVariables, 'APP_ENV' | 'FRONTEND_URL'>) {
    this.allowsAnyOrigin = env.APP_ENV !== Environment.Production;
    this.frontendOrigin = new URL(env.FRONTEND_URL).origin;
  }

  /** For app.enableCors: `true` reflects the request's origin. */
  get corsOrigin(): true | string[] {
    return this.allowsAnyOrigin ? true : [this.frontendOrigin];
  }

  isAllowedOrigin(origin: string | undefined): boolean {
    if (!origin) {
      return false;
    }
    return this.allowsAnyOrigin || origin === this.frontendOrigin;
  }

  /** An absolute http(s) URL whose origin is allowed. */
  isAllowedReturnTo(value: string): boolean {
    try {
      const url = new URL(value);
      return (
        /^https?:$/.test(url.protocol) &&
        !url.username &&
        !url.password &&
        this.isAllowedOrigin(url.origin)
      );
    } catch {
      return false;
    }
  }
}
