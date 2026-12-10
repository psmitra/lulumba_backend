import type { EnvironmentVariables } from '@common/config/env.validation.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { ApiErrorDetail } from '@common/response/response.interface.js';
import {
  pkceS256Challenge,
  randomToken,
  safeEqual,
} from '@common/utils/crypto.util.js';
import type { ProfileEntity } from '@app-types/profile.types.js';
import { LoginSessionRepository } from '@database/repositories/login-session.repository.js';
import { ProfileResponseDto } from '@modules/profiles/dto/profile-response.dto.js';
import { ProfilesService } from '@modules/profiles/service/profiles.service.js';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  OnApplicationBootstrap,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { fileTypeFromBuffer } from 'file-type';
import { decodeJwt } from 'jose';
import {
  LOGIN_SESSION_RECHECK_MS,
  PICTURE_MIME_TYPES,
} from '../auth.constants.js';
import { AccountResponseDto, UpdateAccountDto } from '../dto/account.dto.js';
import type { SignupDto } from '../dto/signup.dto.js';
import {
  GhanaWorksClient,
  GhanaWorksError,
} from '../ghanaworks/ghanaworks.client.js';
import type {
  AuthorizeOptions,
  GhanaWorksUser,
  Picture,
  TokenSet,
  UpdateUserInput,
  VerifiedAccessToken,
} from '../ghanaworks/ghanaworks.client.js';
import type { AuthContext } from '../interfaces/auth-context.interface.js';

export interface LoginStart {
  authorizeUrl: string;
  /**
   * `<state>.<verifier>.<options>`, kept in the OAuth cookie until the
   * callback. `<options>` is base64url JSON of LoginOptions.
   */
  oauthCookie: string;
}

export interface LoginOptions extends AuthorizeOptions {
  /** Frontend URL to land on after the callback (an allowed origin). */
  returnTo?: string;
}

export interface LoginResult {
  tokens: TokenSet;
  /** GhanaWorks /api/v1/auth/me */
  user: GhanaWorksUser;
  profile: ProfileEntity;
}

/** A GhanaWorks access token with no refresh token (password login). */
export interface SessionToken {
  accessToken: string;
  /** Seconds until it expires. */
  expiresIn: number;
}

/** Our field names for GhanaWorks' POST /api/v1/users fields. */
const SIGNUP_FIELDS: Record<string, string> = {
  fname: 'firstName',
  lname: 'lastName',
  email: 'email',
  phone: 'phone',
  country: 'countryId',
  password: 'password',
  password_confirmation: 'password',
};

/** Our field names for GhanaWorks' PATCH /api/v1/auth/me fields. */
const ACCOUNT_FIELDS: Record<string, string> = {
  first_name: 'firstName',
  last_name: 'lastName',
  phone: 'phone',
  country_id: 'countryId',
  state_id: 'stateId',
  street_address: 'streetAddress',
  postal_code: 'postalCode',
};

@Injectable()
export class AuthService implements OnApplicationBootstrap {
  private readonly devShowTokens: boolean;

  constructor(
    private readonly ghanaWorks: GhanaWorksClient,
    private readonly profiles: ProfilesService,
    private readonly loginSessions: LoginSessionRepository,
    private readonly logger: AppLogger,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.devShowTokens = config.get('DEV_SHOW_TOKENS', { infer: true });
  }

  onApplicationBootstrap(): void {
    if (this.devShowTokens) {
      this.logger.warn(
        'DEV_SHOW_TOKENS is enabled: /auth/callback shows the access and refresh tokens instead of redirecting to the frontend',
        AuthService.name,
      );
    }
  }

  startLogin(options: LoginOptions = {}): LoginStart {
    const state = randomToken(16);
    const verifier = randomToken(32);
    const stored: LoginOptions = {
      ...(options.prompt ? { prompt: options.prompt } : {}),
      ...(options.returnTo ? { returnTo: options.returnTo } : {}),
    };
    const encoded = Buffer.from(JSON.stringify(stored)).toString('base64url');
    return {
      authorizeUrl: this.ghanaWorks.authorizeUrl(
        state,
        pkceS256Challenge(verifier),
        options.prompt ? { prompt: options.prompt } : {},
      ),
      oauthCookie: `${state}.${verifier}.${encoded}`,
    };
  }

  /**
   * The options saved by startLogin. Never throws: a missing or damaged
   * cookie means no options.
   */
  loginOptions(oauthCookie: string | undefined): LoginOptions {
    const encoded = (oauthCookie ?? '').split('.')[2];
    if (!encoded) {
      return {};
    }
    try {
      const parsed = JSON.parse(
        Buffer.from(encoded, 'base64url').toString('utf8'),
      ) as Record<string, unknown>;
      return {
        ...(parsed.prompt === 'none' ? { prompt: 'none' as const } : {}),
        ...(typeof parsed.returnTo === 'string'
          ? { returnTo: parsed.returnTo }
          : {}),
      };
    } catch {
      return {};
    }
  }

  /**
   * Finishes the redirect from GhanaWorks: checks `state` against the cookie
   * set by startLogin, exchanges the code (with PKCE and the client secret)
   * and syncs the user's profile from /auth/me. Only active normal user
   * accounts may sign in.
   */
  async completeLogin(
    code: string,
    state: string,
    oauthCookie: string | undefined,
  ): Promise<LoginResult> {
    const [expectedState, verifier] = (oauthCookie ?? '').split('.');
    if (!expectedState || !verifier || !safeEqual(state, expectedState)) {
      throw new UnauthorizedException('Invalid login state');
    }

    const tokens = await this.ghanaWorks.exchangeCode(code, verifier);
    const user = await this.ghanaWorks.me(tokens.access_token);
    assertAllowedAccount(user);
    const profile = await this.profiles.syncFromGhanaWorks(user);
    if (!profile.isActive) {
      throw new ForbiddenException('This social profile is disabled');
    }
    return { tokens, user, profile };
  }

  /**
   * Email + password sign-in through GhanaWorks POST /api/v1/auth/login.
   * The token is recorded as a login session (see LoginSession): only
   * recorded tokens of this kind are accepted by authenticate().
   */
  async passwordLogin(email: string, password: string): Promise<SessionToken> {
    let result;
    try {
      result = await this.ghanaWorks.passwordLogin(email, password);
    } catch (error) {
      if (error instanceof GhanaWorksError && error.status === 401) {
        throw new UnauthorizedException(
          /inactive/i.test(error.detail ?? '')
            ? 'This account is inactive'
            : 'Invalid email or password',
        );
      }
      throw this.ghanaWorksFailure(error, 'Sign-in', {
        email: 'email',
        password: 'password',
      });
    }

    let token: VerifiedAccessToken;
    try {
      token = await this.ghanaWorks.verifyAccessToken(result.access_token);
    } catch (error) {
      this.logger.error(
        `GhanaWorks login token failed verification: ${(error as Error).message}`,
        undefined,
        AuthService.name,
      );
      throw new ServiceUnavailableException(
        'Sign-in is unavailable right now, please try again later',
      );
    }
    if (!token.jti || token.sub !== String(result.user.id)) {
      this.logger.error(
        'GhanaWorks login token has no jti or a different sub than its user',
        undefined,
        AuthService.name,
      );
      throw new ServiceUnavailableException(
        'Sign-in is unavailable right now, please try again later',
      );
    }

    assertAllowedAccount(result.user);
    const profile = await this.profiles.syncFromGhanaWorks(result.user);
    if (!profile.isActive) {
      throw new ForbiddenException('This social profile is disabled');
    }
    await this.loginSessions.create({
      tokenId: token.jti,
      externalUserId: token.sub,
      expiresAt: new Date(token.exp * 1000),
      checkedAt: new Date(),
    });
    return {
      accessToken: result.access_token,
      expiresIn: secondsUntil(token.exp),
    };
  }

  /**
   * Creates a GhanaWorks account (POST /api/v1/users, server to server),
   * then signs it in. If the sign-in fails the account still exists:
   * `null` means "created, please sign in".
   */
  async signup(input: SignupDto, image?: Buffer): Promise<SessionToken | null> {
    const picture = image && (await toPicture(image));
    try {
      await this.ghanaWorks.createUser(
        {
          fname: input.firstName,
          lname: input.lastName,
          email: input.email,
          phone: input.phone,
          country: input.countryId,
          password: input.password,
          password_confirmation: input.password,
        },
        picture,
      );
    } catch (error) {
      throw this.ghanaWorksFailure(error, 'Sign-up', SIGNUP_FIELDS);
    }

    try {
      return await this.passwordLogin(input.email, input.password);
    } catch (error) {
      this.logger.warn(
        `Signed up, but the sign-in after it failed: ${(error as Error).message}`,
        AuthService.name,
      );
      return null;
    }
  }

  /**
   * Renews the token pair, then checks the user with GhanaWorks /auth/me.
   * React calls this on every app load, so this is where the app is gated
   * on /auth/me (hand-off §4).
   *
   * Only a definite answer ends the session (UnauthorizedException or
   * ForbiddenException). If GhanaWorks can't answer right now (429, 5xx,
   * unreachable), the refresh fails with ServiceUnavailableException and
   * the refresh token stays valid for a retry.
   */
  async refresh(refreshToken: string): Promise<TokenSet> {
    let tokens: TokenSet;
    try {
      tokens = await this.ghanaWorks.refresh(refreshToken);
    } catch (error) {
      if (error instanceof GhanaWorksError && error.isRejection) {
        throw new UnauthorizedException('Session ended, please sign in again');
      }
      this.logger.warn(
        `GhanaWorks refresh failed: ${(error as Error).message}`,
        AuthService.name,
      );
      throw new ServiceUnavailableException(
        'GhanaWorks is unavailable, please try again',
      );
    }

    await this.checkSession(
      tokens.access_token,
      subjectOf(tokens.access_token),
    );
    return tokens;
  }

  /**
   * The password-login counterpart of refresh(): the session cookie holds
   * the access token itself. Checks it with GhanaWorks /auth/me (always,
   * this is the app-load gate) and hands it back if it is still good.
   */
  async resumeSession(accessToken: string): Promise<SessionToken> {
    let token: VerifiedAccessToken;
    try {
      token = await this.ghanaWorks.verifyAccessToken(accessToken);
    } catch {
      throw new UnauthorizedException('Session ended, please sign in again');
    }
    if (token.ownClient) {
      throw new UnauthorizedException('Session ended, please sign in again');
    }
    await this.contextFor(token.sub, accessToken, token.iat);
    await this.checkLoginSession(token, accessToken, true);
    return { accessToken, expiresIn: secondsUntil(token.exp) };
  }

  /**
   * Resolves a bearer token to the caller: a GhanaWorks access token that was
   * issued after the user's last logout, and either issued to our OAuth
   * client or recorded by our password login.
   */
  async authenticate(accessToken: string): Promise<AuthContext> {
    let token: VerifiedAccessToken;
    try {
      token = await this.ghanaWorks.verifyAccessToken(accessToken);
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    const context = await this.contextFor(token.sub, accessToken, token.iat);
    if (!token.ownClient) {
      await this.checkLoginSession(token, accessToken, false);
    }
    return context;
  }

  async me(auth: AuthContext): Promise<ProfileResponseDto> {
    const profile = await this.profiles.findByExternalUserId(
      auth.externalUserId,
    );
    if (!profile) {
      throw new UnauthorizedException('Please sign in again');
    }
    return ProfileResponseDto.fromEntity(profile);
  }

  /**
   * The user's GhanaWorks account details (GhanaWorks /auth/me). Also
   * syncs the profile, so the two never show a different name or picture.
   */
  async account(auth: AuthContext): Promise<AccountResponseDto> {
    let user: GhanaWorksUser;
    try {
      user = await this.ghanaWorks.me(auth.accessToken);
    } catch (error) {
      if (error instanceof GhanaWorksError && error.isRejection) {
        throw new UnauthorizedException('Session ended, please sign in again');
      }
      throw this.ghanaWorksFailure(error, 'Account', {});
    }
    await this.profiles.syncFromGhanaWorks(user);
    return AccountResponseDto.fromGhanaWorks(user);
  }

  /** Edits the GhanaWorks account (PATCH /auth/me, scope profile.write). */
  updateAccount(
    auth: AuthContext,
    changes: UpdateAccountDto,
  ): Promise<AccountResponseDto> {
    return this.editAccount('Account update', () =>
      this.ghanaWorks.updateMe(auth.accessToken, changes.toGhanaWorks()),
    );
  }

  /** Replaces the profile picture in GhanaWorks, which crops and stores it. */
  async updatePicture(
    auth: AuthContext,
    image: Buffer | undefined,
  ): Promise<AccountResponseDto> {
    if (!image) {
      throw new BadRequestException('image is required');
    }
    const picture = await toPicture(image);
    return this.editAccount('Picture update', () =>
      this.ghanaWorks.updatePicture(auth.accessToken, picture),
    );
  }

  /** Removes the profile picture in GhanaWorks. */
  removePicture(auth: AuthContext): Promise<AccountResponseDto> {
    const changes: UpdateUserInput = { image: null };
    return this.editAccount('Picture removal', () =>
      this.ghanaWorks.updateMe(auth.accessToken, changes),
    );
  }

  /** A change to the GhanaWorks account, copied to the profile. */
  private async editAccount(
    action: string,
    edit: () => Promise<GhanaWorksUser>,
  ): Promise<AccountResponseDto> {
    let user: GhanaWorksUser;
    try {
      user = await edit();
    } catch (error) {
      if (error instanceof GhanaWorksError && error.status === 401) {
        throw new UnauthorizedException('Session ended, please sign in again');
      }
      if (error instanceof GhanaWorksError && error.status === 403) {
        // A session from before profile.write was requested.
        throw new ForbiddenException(
          'Please sign out and sign in again to edit your account',
        );
      }
      throw this.ghanaWorksFailure(error, action, ACCOUNT_FIELDS);
    }
    await this.profiles.syncFromGhanaWorks(user);
    return AccountResponseDto.fromGhanaWorks(user);
  }

  /** Ends the session here at once, then logs out of GhanaWorks (§3.5). */
  async logout(auth: AuthContext): Promise<void> {
    await this.endSessions(auth.externalUserId);
    try {
      await this.ghanaWorks.logout(auth.accessToken);
    } catch (error) {
      // Our side is already logged out; GhanaWorks will expire its tokens.
      this.logger.warn(
        `GhanaWorks logout failed: ${(error as Error).message}`,
        AuthService.name,
      );
    }
  }

  /** §6 - GhanaWorks says the user logged out somewhere. */
  async backchannelLogout(logoutToken: string): Promise<void> {
    let userId: string;
    try {
      userId = await this.ghanaWorks.verifyLogoutToken(logoutToken);
    } catch {
      throw new UnauthorizedException('Invalid logout token');
    }
    await this.endSessions(userId);
  }

  /**
   * A password-login token must be one recorded by passwordLogin(), and is
   * re-checked with GhanaWorks /auth/me at most every
   * LOGIN_SESSION_RECHECK_MS (`force`: now).
   */
  private async checkLoginSession(
    token: VerifiedAccessToken,
    accessToken: string,
    force: boolean,
  ): Promise<void> {
    const session = token.jti
      ? await this.loginSessions.findByTokenId(token.jti)
      : null;
    if (!session || session.externalUserId !== token.sub) {
      throw new UnauthorizedException('Invalid or expired access token');
    }
    if (
      !force &&
      Date.now() - session.checkedAt.getTime() < LOGIN_SESSION_RECHECK_MS
    ) {
      return;
    }
    await this.checkSession(accessToken, token.sub);
    // Also when GhanaWorks couldn't answer: ask again later, not on every
    // request while it is down.
    await this.loginSessions.markChecked(session.tokenId, new Date());
  }

  /**
   * Checks the user with GhanaWorks /auth/me. A GhanaWorks hiccup here keeps
   * the session rather than losing it. When GhanaWorks rejects the user, the
   * access tokens issued before now stop working too.
   */
  private async checkSession(
    accessToken: string,
    externalUserId: string | undefined,
  ): Promise<void> {
    let user: GhanaWorksUser;
    try {
      user = await this.ghanaWorks.me(accessToken);
    } catch (error) {
      if (error instanceof GhanaWorksError && error.isRejection) {
        if (externalUserId) {
          await this.endSessions(externalUserId);
        }
        throw new UnauthorizedException('Session ended, please sign in again');
      }
      this.logger.warn(
        `GhanaWorks /auth/me failed, keeping the session: ${(error as Error).message}`,
        AuthService.name,
      );
      return;
    }

    try {
      assertAllowedAccount(user);
    } catch (error) {
      await this.endSessions(String(user.id));
      throw error;
    }
    const profile = await this.profiles.syncFromGhanaWorks(user);
    if (!profile.isActive) {
      throw new ForbiddenException('This social profile is disabled');
    }
  }

  /** Every token issued to the user before now stops working here. */
  private async endSessions(externalUserId: string): Promise<void> {
    await this.profiles.markLoggedOut(externalUserId);
    await this.loginSessions.deleteByExternalUserId(externalUserId);
  }

  private async contextFor(
    externalUserId: string,
    accessToken: string,
    issuedAt: number,
  ): Promise<AuthContext> {
    const profile = await this.profiles.findByExternalUserId(externalUserId);
    if (!profile) {
      throw new UnauthorizedException('Please sign in again');
    }
    if (!profile.isActive) {
      throw new ForbiddenException('This social profile is disabled');
    }
    // `iat` has second precision, so a token from the same second as the
    // logout is treated as older (safe side) and rejected too.
    if (
      profile.loggedOutAt &&
      Math.floor(issuedAt) <= Math.floor(profile.loggedOutAt.getTime() / 1000)
    ) {
      throw new UnauthorizedException('Logged out, please sign in again');
    }
    return {
      externalUserId,
      profileId: profile.id,
      accessToken,
    };
  }

  /**
   * A failed GhanaWorks call as an HTTP error for our client: its 422 field
   * errors (renamed with `fields`) as a 400, a 413 or 429 as the same,
   * anything else as a 503. 401/403 are handled by the callers where they mean something
   * to the user; here they are our configuration (client, scope).
   */
  private ghanaWorksFailure(
    error: unknown,
    action: string,
    fields: Record<string, string>,
  ): Error {
    if (!(error instanceof GhanaWorksError)) {
      return error as Error;
    }
    if (error.status === 422) {
      return new BadRequestException({
        message: error.detail ?? 'Validation failed',
        details: fieldDetails(error.fieldErrors ?? {}, fields),
      });
    }
    if (error.status === 413) {
      return new PayloadTooLargeException('The picture is too large');
    }
    if (error.status === 429) {
      return new HttpException(
        'Too many attempts, please wait a minute and try again',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (!error.isUnavailable) {
      this.logger.error(
        `${action} failed at GhanaWorks: ${error.message}`,
        undefined,
        AuthService.name,
      );
    } else {
      this.logger.warn(
        `${action} failed, GhanaWorks unavailable: ${error.message}`,
        AuthService.name,
      );
    }
    return new ServiceUnavailableException(
      `${action} is unavailable right now, please try again later`,
    );
  }
}

/**
 * An uploaded profile picture, checked by its bytes: the name and MIME type
 * the client sends can be wrong, and GhanaWorks uses the name's extension.
 */
async function toPicture(image: Buffer): Promise<Picture> {
  const type = await fileTypeFromBuffer(image);
  if (!type || !PICTURE_MIME_TYPES.includes(type.mime)) {
    throw new UnsupportedMediaTypeException(
      'The picture must be a JPEG or PNG image',
    );
  }
  return {
    data: image,
    mimeType: type.mime,
    fileName: `picture.${type.ext}`,
  };
}

/** GhanaWorks SSO is for normal, active user accounts only. */
function assertAllowedAccount(user: GhanaWorksUser): void {
  if (user.account_type !== 'user' || user.status !== 'active') {
    throw new ForbiddenException(
      'Only active GhanaWorks user accounts can sign in',
    );
  }
}

/**
 * The `sub` of a token fresh from GhanaWorks' token endpoint (so trusted
 * without verifying it), or undefined if it can't be read.
 */
function subjectOf(accessToken: string): string | undefined {
  try {
    const { sub } = decodeJwt(accessToken);
    return sub;
  } catch {
    return undefined;
  }
}

function secondsUntil(epochSeconds: number): number {
  return Math.max(0, epochSeconds - Math.floor(Date.now() / 1000));
}

/** GhanaWorks' Laravel field errors, with our field names. */
function fieldDetails(
  errors: Record<string, string[]>,
  fields: Record<string, string>,
): ApiErrorDetail[] {
  return Object.entries(errors).flatMap(([field, messages]) =>
    messages.map((message) => ({
      field: fields[field] ?? field,
      message,
    })),
  );
}
