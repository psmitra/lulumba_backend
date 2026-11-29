import type { EnvironmentVariables } from '@common/config/env.validation.js';
import { OriginPolicy } from '@common/config/origin-policy.js';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { CSRF_HEADER } from '../auth.constants.js';

/**
 * For routes authenticated by the refresh cookie. SameSite alone isn't enough
 * because sibling subdomains count as the same site, so the request must also
 * come from an allowed origin (FRONTEND_URL in production, see OriginPolicy)
 * and carry a custom header.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  private readonly origins: OriginPolicy;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.origins = new OriginPolicy({
      APP_ENV: config.get('APP_ENV', { infer: true }),
      FRONTEND_URL: config.get('FRONTEND_URL', { infer: true }),
    });
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (
      !this.origins.isAllowedOrigin(request.headers.origin) ||
      request.headers[CSRF_HEADER] !== '1'
    ) {
      throw new ForbiddenException('Cross-site request blocked');
    }
    return true;
  }
}
