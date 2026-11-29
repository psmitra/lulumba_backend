import type { EnvironmentVariables } from '@common/config/env.validation.js';
import { OriginPolicy } from '@common/config/origin-policy.js';
import { API_BASE_PATH } from '@common/constants/api.constants.js';
import type { ApiResponse } from '@common/response/response.interface.js';
import { successResponse } from '@common/response/response.util.js';
import {
  ApiErrorResponses,
  ApiSuccessResponse,
} from '@common/swagger/swagger.decorators.js';
import { SWAGGER_AUTH } from '@common/swagger/swagger.setup.js';
import { ProfileResponseDto } from '@modules/profiles/dto/profile-response.dto.js';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiBody,
  ApiConsumes,
  ApiExcludeEndpoint,
  ApiFoundResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import type { CookieOptions, Request, Response } from 'express';
import { decodeJwt } from 'jose';
import {
  CSRF_HEADER,
  OAUTH_COOKIE,
  REFRESH_COOKIE,
} from '../auth.constants.js';
import { CurrentAuth } from '../decorators/current-auth.decorator.js';
import { Public } from '../decorators/public.decorator.js';
import { AccessTokenResponseDto } from '../dto/access-token-response.dto.js';
import { GhanaWorksError } from '../ghanaworks/ghanaworks.client.js';
import type { TokenSet } from '../ghanaworks/ghanaworks.client.js';
import { CsrfGuard } from '../guards/csrf.guard.js';
import type { AuthContext } from '../interfaces/auth-context.interface.js';
import { AuthService } from '../service/auth.service.js';
import type { LoginResult } from '../service/auth.service.js';

@ApiTags('auth')
@ApiErrorResponses(HttpStatus.TOO_MANY_REQUESTS)
@Controller('auth')
export class AuthController {
  private readonly frontendUrl: string;
  private readonly secureCookies: boolean;
  private readonly devShowTokens: boolean;
  /** FRONTEND_URL only in production, any origin elsewhere. */
  private readonly origins: OriginPolicy;
  /**
   * Outside production the refresh cookie is SameSite=None, so frontends on
   * other sites (e.g. localhost) receive it. Browsers drop SameSite=None
   * cookies that aren't Secure, so it stays Strict with COOKIE_SECURE=false.
   */
  private readonly crossSiteRefresh: boolean;

  constructor(
    private readonly auth: AuthService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.frontendUrl = config.get('FRONTEND_URL', { infer: true });
    this.secureCookies = config.get('COOKIE_SECURE', { infer: true });
    this.devShowTokens = config.get('DEV_SHOW_TOKENS', { infer: true });
    this.origins = new OriginPolicy({
      APP_ENV: config.get('APP_ENV', { infer: true }),
      FRONTEND_URL: this.frontendUrl,
    });
    this.crossSiteRefresh = this.origins.allowsAnyOrigin && this.secureCookies;
  }

  /** Step 1: the "Sign in" link. Redirects to GhanaWorks. */
  @Public()
  @Get('login')
  @ApiOperation({
    summary: 'Start GhanaWorks sign-in',
    description:
      'Open in the browser (not via "Try it out"): redirects to GhanaWorks.',
  })
  @ApiQuery({
    name: 'prompt',
    required: false,
    enum: ['none'],
    description:
      'Silent sign-in: no GhanaWorks screen. If the user is not signed in to ' +
      'GhanaWorks, they come back with `?auth_error=login_required`.',
  })
  @ApiQuery({
    name: 'return_to',
    required: false,
    description:
      'Frontend URL to land on after sign-in (default FRONTEND_URL), e.g. ' +
      '`http://localhost:5173`. In production it must be on FRONTEND_URL; ' +
      'on other servers any http(s) URL is accepted.',
  })
  @ApiFoundResponse({ description: 'Redirect to the GhanaWorks login page' })
  @ApiErrorResponses(HttpStatus.BAD_REQUEST)
  login(
    @Query('prompt') prompt: string | undefined,
    @Query('return_to') returnTo: string | undefined,
    @Res() res: Response,
  ): void {
    if (prompt !== undefined && prompt !== 'none') {
      throw new BadRequestException('prompt must be "none" or omitted');
    }
    if (returnTo !== undefined && !this.origins.isAllowedReturnTo(returnTo)) {
      throw new BadRequestException(
        this.origins.allowsAnyOrigin
          ? 'return_to must be an absolute http(s) URL'
          : 'return_to must be a URL on FRONTEND_URL',
      );
    }
    const { authorizeUrl, oauthCookie } = this.auth.startLogin({
      ...(prompt === 'none' ? { prompt } : {}),
      ...(returnTo ? { returnTo } : {}),
    });
    res.cookie(OAUTH_COOKIE.name, oauthCookie, this.cookie(OAUTH_COOKIE));
    res.redirect(authorizeUrl);
  }

  /**
   * Step 2: GhanaWorks redirects back here. On success the refresh token is
   * stored in an HttpOnly cookie and the browser goes to the React app,
   * which then calls POST /auth/refresh for its access token.
   * With DEV_SHOW_TOKENS=true it shows the tokens as JSON instead.
   * Failures go to FRONTEND_URL?auth_error=<code>, see loginErrorCode().
   * Both land on `return_to` instead when /auth/login was given one.
   */
  @Public()
  @Get('callback')
  @ApiExcludeEndpoint()
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const oauthCookie = readCookie(req, OAUTH_COOKIE.name);
    res.clearCookie(OAUTH_COOKIE.name, this.cookie(OAUTH_COOKIE, false));
    const options = this.auth.loginOptions(oauthCookie);
    // Checked again here: APP_ENV may have changed since /auth/login.
    const returnTo =
      options.returnTo && this.origins.isAllowedReturnTo(options.returnTo)
        ? options.returnTo
        : undefined;

    if (error) {
      return this.backToFrontend(
        res,
        options.prompt === 'none' && error === 'access_denied'
          ? 'login_required'
          : sanitizeErrorCode(error),
        returnTo,
      );
    }
    if (!code || !state) {
      return this.backToFrontend(res, 'invalid_request', returnTo);
    }
    let login: LoginResult;
    try {
      login = await this.auth.completeLogin(code, state, oauthCookie);
    } catch (failure) {
      return this.backToFrontend(res, loginErrorCode(failure), returnTo);
    }
    this.setRefreshCookie(res, login.tokens);
    if (this.devShowTokens) {
      return this.showTokens(req, res, login);
    }
    this.backToFrontend(res, undefined, returnTo);
  }

  /** Step 3: React gets (and later renews) its access token. */
  @Public()
  @UseGuards(CsrfGuard)
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get or renew the access token',
    description:
      `Authenticated by the \`${REFRESH_COOKIE.name}\` cookie. Must come from ` +
      `FRONTEND_URL with \`${CSRF_HEADER}: 1\`, so it can't be tried from here. ` +
      'Call it on every app load: it also checks the user with GhanaWorks ' +
      '`/api/v1/auth/me`. `401`: signed out, show the sign-in. `503`: ' +
      'GhanaWorks is unavailable; the session is kept, retry later.',
  })
  // Cookie AND header: one requirement object holding both schemes.
  @ApiSecurity({ [SWAGGER_AUTH.refreshCookie]: [], [SWAGGER_AUTH.csrf]: [] })
  @ApiSuccessResponse(AccessTokenResponseDto)
  @ApiErrorResponses(
    HttpStatus.UNAUTHORIZED,
    HttpStatus.FORBIDDEN,
    HttpStatus.SERVICE_UNAVAILABLE,
  )
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<AccessTokenResponseDto>> {
    const refreshToken = readCookie(req, REFRESH_COOKIE.name);
    try {
      if (!refreshToken) {
        throw new UnauthorizedException('Not signed in');
      }
      const tokens = await this.auth.refresh(refreshToken);
      this.setRefreshCookie(res, tokens);
      return successResponse({
        accessToken: tokens.access_token,
        expiresIn: tokens.expires_in,
      });
    } catch (error) {
      // GhanaWorks unavailable (429, 5xx, down): keep the cookie for a retry.
      if (
        !(error instanceof UnauthorizedException) &&
        !(error instanceof ForbiddenException)
      ) {
        throw error;
      }
      // Logged out, disabled or not allowed (§3.3): end the session.
      res.clearCookie(REFRESH_COOKIE.name, this.cookie(REFRESH_COOKIE, false));
      throw new UnauthorizedException('Session ended, please sign in again');
    }
  }

  @Get('me')
  @ApiOperation({ summary: "The signed-in user's profile" })
  @ApiSuccessResponse(ProfileResponseDto)
  @ApiErrorResponses(HttpStatus.UNAUTHORIZED)
  async me(
    @CurrentAuth() auth: AuthContext,
  ): Promise<ApiResponse<ProfileResponseDto>> {
    return successResponse(await this.auth.me(auth));
  }

  /** Logs out of the social app, GhanaWorks and every other portal. */
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Sign out everywhere (app, GhanaWorks, portals)' })
  @ApiNoContentResponse({ description: 'Signed out; refresh cookie cleared' })
  @ApiErrorResponses(HttpStatus.UNAUTHORIZED)
  async logout(
    @CurrentAuth() auth: AuthContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(auth);
    res.clearCookie(REFRESH_COOKIE.name, this.cookie(REFRESH_COOKIE, false));
  }

  /** GhanaWorks back-channel logout (§6), form-encoded `logout_token`. */
  @Public()
  @Post('backchannel-logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'GhanaWorks back-channel logout',
    description: 'Called server-to-server by GhanaWorks, not by clients.',
  })
  @ApiConsumes('application/x-www-form-urlencoded')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['logout_token'],
      properties: { logout_token: { type: 'string' } },
    },
  })
  @ApiOkResponse({ description: 'Sessions for that user ended' })
  @ApiErrorResponses(HttpStatus.BAD_REQUEST)
  async backchannelLogout(
    @Body('logout_token') logoutToken: unknown,
  ): Promise<void> {
    if (typeof logoutToken !== 'string' || !logoutToken) {
      throw new BadRequestException('logout_token is required');
    }
    await this.auth.backchannelLogout(logoutToken);
  }

  private setRefreshCookie(res: Response, tokens: TokenSet): void {
    res.cookie(
      REFRESH_COOKIE.name,
      tokens.refresh_token,
      this.cookie(REFRESH_COOKIE),
    );
  }

  /**
   * DEV_SHOW_TOKENS (never in production): the login result as JSON, so the
   * API can be tried from Swagger, Postman or curl without a frontend.
   */
  private showTokens(req: Request, res: Response, login: LoginResult): void {
    const { tokens, user, profile } = login;
    const api = `${req.protocol}://${req.get('host')}`;
    const auth = `${api}${API_BASE_PATH}/auth`;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      warning:
        'Development only (DEV_SHOW_TOKENS=true). Never enable in production.',
      accessToken: tokens.access_token,
      expiresIn: tokens.expires_in,
      expiresAt: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
      refreshToken: tokens.refresh_token,
      accessTokenClaims: decodeJwt(tokens.access_token),
      ghanaWorksUser: user,
      profile: ProfileResponseDto.fromEntity(profile),
      howTo: {
        callTheApi: 'Send the header  Authorization: Bearer <accessToken>',
        swagger: `${api}/docs -> Authorize -> paste accessToken`,
        curl: `curl.exe ${auth}/me -H "Authorization: Bearer ${tokens.access_token}"`,
        newAccessToken:
          `Open ${auth}/login again. Or POST ${auth}/refresh with headers ` +
          `Origin: ${new URL(this.frontendUrl).origin}, ${CSRF_HEADER}: 1, ` +
          `Cookie: ${REFRESH_COOKIE.name}=<refreshToken>. ` +
          'Each refresh token works once; the response cookie holds the next one.',
      },
    });
  }

  /** `returnTo` (already checked) or FRONTEND_URL, plus `auth_error`. */
  private backToFrontend(
    res: Response,
    error?: string,
    returnTo?: string,
  ): void {
    const url = new URL(returnTo ?? this.frontendUrl);
    if (error) {
      url.searchParams.set('auth_error', error);
    }
    res.redirect(url.toString());
  }

  // Host-only (no Domain), HttpOnly cookies scoped to the auth routes.
  // Outside production the refresh cookie is SameSite=None (see
  // crossSiteRefresh); the CSRF guard's header check still applies.
  private cookie(
    spec: typeof REFRESH_COOKIE | typeof OAUTH_COOKIE,
    withMaxAge = true,
  ): CookieOptions {
    const sameSite =
      spec === REFRESH_COOKIE && this.crossSiteRefresh ? 'none' : spec.sameSite;
    return {
      httpOnly: true,
      secure: this.secureCookies,
      sameSite,
      path: spec.path,
      ...(withMaxAge ? { maxAge: spec.maxAgeMs } : {}),
    };
  }
}

/**
 * `auth_error` codes for a failed callback:
 * - `account_not_allowed`: not an active normal GhanaWorks user, or the
 *   social profile is disabled
 * - `invalid_client`: wrong client id/secret or redirect URL (configuration)
 * - `rate_limited`: GhanaWorks answered 429, try again shortly
 * - `ghanaworks_unavailable`: GhanaWorks down or unreachable
 * - `login_failed`: anything else (bad state, expired or reused code)
 */
function loginErrorCode(error: unknown): string {
  if (error instanceof ForbiddenException) {
    return 'account_not_allowed';
  }
  if (!(error instanceof GhanaWorksError)) {
    return 'login_failed';
  }
  if (error.code === 'invalid_client') {
    return 'invalid_client';
  }
  if (error.status === 429) {
    return 'rate_limited';
  }
  if (error.status === 0 || error.status >= 500) {
    return 'ghanaworks_unavailable';
  }
  return 'login_failed';
}

/** GhanaWorks' `?error=` goes into our redirect: keep it a plain code. */
function sanitizeErrorCode(error: string): string {
  return /^[A-Za-z0-9_.-]{1,64}$/.test(error) ? error : 'login_failed';
}

function readCookie(req: Request, name: string): string | undefined {
  const value: unknown = (req.cookies as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : undefined;
}
