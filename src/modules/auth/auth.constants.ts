import { API_BASE_PATH } from '@common/constants/api.constants.js';

export const IS_PUBLIC_KEY = 'auth:isPublic';
export const IS_OPTIONAL_AUTH_KEY = 'auth:isOptional';

/**
 * Required on POST /auth/refresh. A cross-origin page can only send it after
 * a CORS preflight, which only FRONTEND_URL passes.
 */
export const CSRF_HEADER = 'x-csrf-protection';

/** GhanaWorks refresh token. HttpOnly; React never sees it. */
export const REFRESH_COOKIE = {
  name: 'lumumba_rt',
  path: `${API_BASE_PATH}/auth`,
  sameSite: 'strict',
  maxAgeMs: 30 * 24 * 60 * 60 * 1000,
} as const;

/**
 * OAuth `state` and PKCE verifier between /auth/login and /auth/callback.
 * SameSite=Lax: the callback is a top-level redirect from GhanaWorks.
 */
export const OAUTH_COOKIE = {
  name: 'lumumba_oauth',
  path: `${API_BASE_PATH}/auth/callback`,
  sameSite: 'lax',
  maxAgeMs: 10 * 60 * 1000,
} as const;

/**
 * GhanaWorks access token from email + password sign-in (POST
 * /auth/password-login or /auth/signup). It has no refresh token, so the
 * token itself is kept, HttpOnly, until it expires (30 days); POST
 * /auth/refresh hands it to React after checking it with GhanaWorks.
 * `maxAgeMs` is a ceiling: the cookie ends with the token.
 */
export const SESSION_COOKIE = {
  name: 'lumumba_session',
  path: `${API_BASE_PATH}/auth`,
  sameSite: 'strict',
  maxAgeMs: 30 * 24 * 60 * 60 * 1000,
} as const;

/**
 * How often a password-login token is re-checked with GhanaWorks
 * `/api/v1/auth/me`. GhanaWorks revokes it on logout anywhere but sends no
 * back-channel logout for it, so this is how late such a logout can be
 * noticed here.
 */
export const LOGIN_SESSION_RECHECK_MS = 60_000;

/** Profile picture limits, as GhanaWorks' (it also wants 600x600 or more). */
export const PICTURE_MAX_BYTES = 10 * 1024 * 1024;
export const PICTURE_MIME_TYPES: readonly string[] = [
  'image/jpeg',
  'image/png',
];

/**
 * Rate limit for email + password sign-in and sign-up: AUTH_THROTTLE_LIMIT
 * per minute per IP (validated at startup, default 10).
 */
export const AUTH_THROTTLE = {
  default: {
    ttl: 60_000,
    limit: () => Number(process.env.AUTH_THROTTLE_LIMIT) || 10,
  },
};
