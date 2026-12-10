import type { EnvironmentVariables } from '@common/config/env.validation.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, jwtVerify } from 'jose';

/** Response of POST /oauth/token. */
export interface TokenSet {
  token_type: 'Bearer';
  expires_in: number;
  access_token: string;
  refresh_token: string;
}

/** Response of GET /api/v1/auth/me (fields this app relies on). */
export interface GhanaWorksUser {
  id: number;
  account_type: string;
  first_name?: string | null;
  last_name?: string | null;
  name: string;
  email?: string | null;
  phone?: string | null;
  image_url?: string | null;
  country_id?: number | null;
  state_id?: number | null;
  address?: string | null;
  street_address?: string | null;
  postal_code?: string | null;
  status: string;
}

/** Response of POST /api/v1/auth/login. There is no refresh token. */
export interface PasswordLoginResult {
  token_type: 'Bearer';
  access_token: string;
  /** ISO 8601; the token also ends on POST /api/v1/auth/logout. */
  expires_at: string | null;
  scopes: string[];
  user: GhanaWorksUser;
}

/** A country of GET /api/v1/countries (fields this app relies on). */
export interface GhanaWorksCountry {
  id: number;
  name: string;
  iso_code?: string | null;
  currency?: string | null;
  logo_url?: string | null;
  flag_webp_url?: string | null;
  flag_gif_url?: string | null;
  flag_small_gif_url?: string | null;
  anthem_url?: string | null;
}

/** Body of POST /api/v1/users (GhanaWorks' field names). */
export interface CreateUserInput {
  fname: string;
  lname: string;
  email: string;
  phone: string;
  country: number;
  password: string;
  password_confirmation: string;
}

/** Body of PATCH /api/v1/auth/me: only the fields to change. */
export interface UpdateUserInput {
  first_name?: string;
  last_name?: string;
  phone?: string;
  country_id?: number;
  state_id?: number | null;
  street_address?: string | null;
  postal_code?: string | null;
  /** Only null, which removes the picture; updatePicture() sets one. */
  image?: null;
}

/** A profile picture to send to GhanaWorks. */
export interface Picture {
  data: Buffer;
  mimeType: string;
  fileName: string;
}

export interface VerifiedAccessToken {
  sub: string;
  /** Issued-at, seconds since epoch. */
  iat: number;
  /** Expiry, seconds since epoch. */
  exp: number;
  /** Token id (Passport's access token id), if the token has one. */
  jti?: string;
  /** True when `aud` is this app's OAuth client (Authorization Code flow). */
  ownClient: boolean;
}

/** What a GhanaWorks error body said, beyond the status. */
export interface GhanaWorksErrorBody {
  /** OAuth `error`, e.g. `invalid_grant`. */
  code?: string;
  /** Laravel's `message`, e.g. `Invalid email or password.` */
  message?: string;
  /** Laravel's 422 `errors`: field name -> messages. */
  fieldErrors?: Record<string, string[]>;
}

/** A non-2xx answer from GhanaWorks. */
export class GhanaWorksError extends Error {
  /** OAuth `error` from the JSON body, e.g. `invalid_grant`. */
  readonly code?: string;
  /** GhanaWorks' own message, e.g. `Invalid email or password.` */
  readonly detail?: string;
  readonly fieldErrors?: Record<string, string[]>;

  constructor(
    readonly status: number,
    readonly endpoint: string,
    body: GhanaWorksErrorBody | string = {},
  ) {
    const parsed = typeof body === 'string' ? { code: body } : body;
    super(
      `GhanaWorks ${endpoint} responded ${status}${parsed.code ? ` (${parsed.code})` : ''}`,
    );
    this.name = 'GhanaWorksError';
    this.code = parsed.code;
    this.detail = parsed.message;
    this.fieldErrors = parsed.fieldErrors;
  }

  /**
   * 400/401: the code or refresh token was rejected, or the user logged out
   * or was disabled. Anything else (429, 5xx) is worth retrying.
   */
  get isRejection(): boolean {
    return this.status === 400 || this.status === 401;
  }

  /** 429, 5xx or unreachable: GhanaWorks can't answer right now. */
  get isUnavailable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface AuthorizeOptions {
  /** `none`: no sign-in screen; `access_denied` if not signed in. */
  prompt?: 'none';
}

const BACKCHANNEL_LOGOUT_EVENT =
  'http://schemas.openid.net/event/backchannel-logout';
const CLOCK_TOLERANCE_SECONDS = 30;
const TIMEOUT_MS = 10_000;
/** GhanaWorks resizes and stores a picture before answering. */
const UPLOAD_TIMEOUT_MS = 30_000;
/** Renew the client_credentials token this long before it expires. */
const SERVER_TOKEN_MARGIN_MS = 60_000;

/**
 * GhanaWorks SSO (OAuth 2.0 Authorization Code + PKCE), as described in
 * GhanaWorks' "SSO Integration" guide, plus its first-party API: email +
 * password login and server-to-server user creation. This API is a
 * confidential client: the client secret never leaves the server.
 */
@Injectable()
export class GhanaWorksClient {
  private readonly baseUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly scopes: string;
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;
  /** Server-to-server token (scope users.create), reused until it expires. */
  private serverToken?: { value: string; expiresAt: number };

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.baseUrl = config
      .get('GHANAWORKS_URL', { infer: true })
      .replace(/\/+$/, '');
    this.clientId = config.get('GHANAWORKS_CLIENT_ID', { infer: true });
    this.clientSecret = config.get('GHANAWORKS_CLIENT_SECRET', { infer: true });
    this.redirectUri = config.get('GHANAWORKS_REDIRECT_URI', { infer: true });
    this.scopes = config.get('GHANAWORKS_SCOPES', { infer: true });
    // The guide allows caching the key for an hour.
    this.jwks = createRemoteJWKSet(
      new URL(`${this.baseUrl}/.well-known/jwks.json`),
      { cacheMaxAge: 60 * 60 * 1000 },
    );
  }

  /** §3.1 - where to send the browser to sign in. */
  authorizeUrl(
    state: string,
    codeChallenge: string,
    options: AuthorizeOptions = {},
  ): string {
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: this.scopes,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    if (options.prompt) {
      params.set('prompt', options.prompt);
    }
    return `${this.baseUrl}/oauth/authorize?${params.toString()}`;
  }

  /** §3.2 - authorization code -> tokens. */
  exchangeCode(code: string, codeVerifier: string): Promise<TokenSet> {
    return this.token({
      grant_type: 'authorization_code',
      redirect_uri: this.redirectUri,
      code,
      code_verifier: codeVerifier,
    });
  }

  /** §3.3 - a new token pair; the old refresh token stops working. */
  refresh(refreshToken: string): Promise<TokenSet> {
    return this.token({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
  }

  /** §3.4 */
  async me(accessToken: string): Promise<GhanaWorksUser> {
    const response = await this.request('/api/v1/auth/me', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return (await response.json()) as GhanaWorksUser;
  }

  /** PATCH /api/v1/auth/me (scope `profile.write`); returns the new profile. */
  async updateMe(
    accessToken: string,
    changes: UpdateUserInput,
  ): Promise<GhanaWorksUser> {
    const response = await this.request('/api/v1/auth/me', {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(changes),
    });
    return (await response.json()) as GhanaWorksUser;
  }

  /**
   * Replaces the profile picture (PATCH /api/v1/auth/me, scope
   * `profile.write`); returns the new profile. PHP doesn't read multipart
   * PATCH bodies, so GhanaWorks takes it as a POST with `_method=PATCH`.
   */
  async updatePicture(
    accessToken: string,
    picture: Picture,
  ): Promise<GhanaWorksUser> {
    const response = await this.request(
      '/api/v1/auth/me',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        body: multipart({ _method: 'PATCH' }, picture),
      },
      UPLOAD_TIMEOUT_MS,
    );
    return (await response.json()) as GhanaWorksUser;
  }

  /**
   * §3.5 - logs the user out of GhanaWorks and every portal: GhanaWorks
   * revokes all of the user's tokens and sends back-channel logouts.
   */
  async logout(accessToken: string): Promise<void> {
    await this.request('/api/v1/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  }

  /**
   * POST /api/v1/auth/login: email + password sign-in for first-party apps.
   * The token lasts 30 days, has no refresh token and is not issued to our
   * OAuth client (its `aud` is GhanaWorks' "API login" client).
   */
  async passwordLogin(
    email: string,
    password: string,
  ): Promise<PasswordLoginResult> {
    const response = await this.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    return (await response.json()) as PasswordLoginResult;
  }

  /** GET /api/v1/countries (public): every country, in GhanaWorks' order. */
  async countries(): Promise<GhanaWorksCountry[]> {
    const path = '/api/v1/countries';
    const response = await this.request(path, { headers: {} });
    const body = (await response.json()) as { data?: GhanaWorksCountry[] };
    if (!Array.isArray(body.data)) {
      throw new GhanaWorksError(response.status, path, 'unexpected_body');
    }
    return body.data;
  }

  /**
   * POST /api/v1/users: creates a normal, active user account, server to
   * server (client_credentials token with scope `users.create`).
   */
  async createUser(
    input: CreateUserInput,
    picture?: Picture,
  ): Promise<{ id: number }> {
    const token = await this.getServerToken();
    const authorization = { Authorization: `Bearer ${token}` };
    try {
      const response = picture
        ? await this.request(
            '/api/v1/users',
            {
              method: 'POST',
              headers: authorization,
              body: multipart({ ...input }, picture),
            },
            UPLOAD_TIMEOUT_MS,
          )
        : await this.request('/api/v1/users', {
            method: 'POST',
            headers: { ...authorization, 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
          });
      return (await response.json()) as { id: number };
    } catch (error) {
      if (error instanceof GhanaWorksError && error.status === 401) {
        // Revoked, or the secret changed: fetch a new token next time.
        this.serverToken = undefined;
      }
      throw error;
    }
  }

  /**
   * Signature (JWKS), RS256 and expiry of a GhanaWorks user token.
   * `ownClient` says whether it was issued to this app's OAuth client; any
   * other token must be checked further by the caller.
   */
  async verifyAccessToken(token: string): Promise<VerifiedAccessToken> {
    const { payload } = await jwtVerify(token, this.jwks, {
      algorithms: ['RS256'],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ['sub', 'iat', 'exp'],
    });
    const audience = ([] as string[]).concat(payload.aud ?? []);
    return {
      sub: String(payload.sub),
      iat: payload.iat!,
      exp: payload.exp!,
      ...(typeof payload.jti === 'string' ? { jti: payload.jti } : {}),
      ownClient: audience.includes(this.clientId),
    };
  }

  /** §6 - returns the user id to log out. */
  async verifyLogoutToken(token: string): Promise<string> {
    const { payload } = await jwtVerify(token, this.jwks, {
      algorithms: ['RS256'],
      issuer: this.baseUrl,
      audience: this.clientId,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ['sub', 'iat', 'exp', 'jti', 'events'],
    });
    const events = payload.events as Record<string, unknown> | undefined;
    if (
      !events ||
      typeof events !== 'object' ||
      !(BACKCHANNEL_LOGOUT_EVENT in events)
    ) {
      throw new Error('Not a back-channel logout token');
    }
    return String(payload.sub);
  }

  /** A client_credentials token with scope `users.create`, cached. */
  private async getServerToken(): Promise<string> {
    if (this.serverToken && this.serverToken.expiresAt > Date.now()) {
      return this.serverToken.value;
    }
    const tokens = await this.token({
      grant_type: 'client_credentials',
      scope: 'users.create',
    });
    this.serverToken = {
      value: tokens.access_token,
      expiresAt: Date.now() + tokens.expires_in * 1000 - SERVER_TOKEN_MARGIN_MS,
    };
    return tokens.access_token;
  }

  private async token(params: Record<string, string>): Promise<TokenSet> {
    const response = await this.request('/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        ...params,
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }),
    });
    return (await response.json()) as TokenSet;
  }

  private async request(
    path: string,
    init: Omit<RequestInit, 'headers'> & { headers: Record<string, string> },
    timeoutMs = TIMEOUT_MS,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: { Accept: 'application/json', ...init.headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // Unreachable or timed out (status 0: never a rejection).
      throw new GhanaWorksError(0, path, 'unreachable');
    }
    if (!response.ok) {
      throw new GhanaWorksError(
        response.status,
        path,
        await errorBody(response),
      );
    }
    return response;
  }
}

/** A multipart body; fetch sets its Content-Type (with the boundary). */
function multipart(
  fields: Record<string, string | number>,
  picture: Picture,
): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    form.append(name, String(value));
  }
  form.append(
    'image',
    new Blob([new Uint8Array(picture.data)], { type: picture.mimeType }),
    picture.fileName,
  );
  return form;
}

/** The useful parts of a GhanaWorks JSON error body, if any. */
async function errorBody(response: Response): Promise<GhanaWorksErrorBody> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {};
  }
  if (!body || typeof body !== 'object') {
    return {};
  }
  const { error, message, errors } = body as Record<string, unknown>;
  const parsed: GhanaWorksErrorBody = {};
  if (typeof error === 'string') parsed.code = error;
  if (typeof message === 'string') parsed.message = message;
  if (errors && typeof errors === 'object') {
    parsed.fieldErrors = {};
    for (const [field, messages] of Object.entries(errors)) {
      parsed.fieldErrors[field] = ([] as unknown[])
        .concat(messages)
        .map((item) => String(item));
    }
  }
  return parsed;
}
