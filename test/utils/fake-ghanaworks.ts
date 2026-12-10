import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, SignJWT } from 'jose';
import type { JWTPayload } from 'jose';
import type { GhanaWorksUser } from '@modules/auth/ghanaworks/ghanaworks.client.js';

export const CLIENT_ID = '3';
export const CLIENT_SECRET = 'test-client-secret';
/** GhanaWorks' "API login" personal access client: `aud` of login tokens. */
export const LOGIN_CLIENT_ID = '9';
/** What POST /api/v1/auth/login tokens carry (GhanaWorks LOGIN_SCOPES). */
const LOGIN_SCOPES = [
  'profile',
  'profile.write',
  'users.read',
  'favorites.read',
  'favorites.write',
];
const KID = 'gw-test';

const ASSETS = 'https://ghanaworks.test/assets';

/** GET /api/v1/countries; the second one has no files on the server. */
const COUNTRIES = [
  {
    id: 21,
    name: 'Ghana',
    iso_code: 'GH',
    currency: 'GHS',
    logo_path: 'assets/country-logo/ghana.png',
    logo_url: `${ASSETS}/country-logo/ghana.png`,
    flag_gif_path: 'assets/flag-gif/ghana-flag.gif',
    flag_gif_url: `${ASSETS}/flag-gif/ghana-flag.gif`,
    flag_small_gif_path: 'assets/flag-small/ghana-flag.gif',
    flag_small_gif_url: `${ASSETS}/flag-small/ghana-flag.gif`,
    flag_webp_path: 'assets/flag-webp/ghana-flag.webp',
    flag_webp_url: `${ASSETS}/flag-webp/ghana-flag.webp`,
    anthem_path: 'assets/national-anthem/ghana-flag.mp3',
    anthem_url: `${ASSETS}/national-anthem/ghana-flag.mp3`,
  },
  {
    id: 2,
    name: 'Atlantis',
    iso_code: null,
    currency: null,
    logo_path: null,
    logo_url: null,
    flag_gif_path: null,
    flag_gif_url: null,
    flag_small_gif_path: null,
    flag_small_gif_url: null,
    flag_webp_path: null,
    flag_webp_url: null,
    anthem_path: null,
    anthem_url: null,
  },
];

interface PendingCode {
  user: GhanaWorksUser;
  codeChallenge: string;
  redirectUri: string;
}

/**
 * In-process stand-in for GhanaWorks, implementing the endpoints of its SSO
 * guide (/oauth/token, /api/v1/auth/me, /api/v1/auth/logout, JWKS) and of
 * its first-party API (POST /api/v1/auth/login, PATCH /api/v1/auth/me,
 * POST /api/v1/users, GET /api/v1/countries).
 */
export class FakeGhanaWorks {
  readonly privateKey: KeyObject;
  readonly logoutCalls: string[] = [];
  /** Bodies GhanaWorks received on POST /api/v1/users. */
  readonly createdUsers: Record<string, unknown>[] = [];
  /** Pictures GhanaWorks received (POST /auth/me and POST /users). */
  readonly pictures: { name: string; type: string; data: Buffer }[] = [];
  /** Answers given on GET /api/v1/countries. */
  countryRequests = 0;
  /** client_credentials tokens issued. */
  serverTokensIssued = 0;
  /** User ids for accounts created through POST /api/v1/users. */
  nextUserId = 90_000;
  baseUrl = '';
  redirectUri = '';

  private readonly server: Server;
  private readonly codes = new Map<string, PendingCode>();
  private readonly refreshTokens = new Map<string, GhanaWorksUser>();
  private readonly accessTokens = new Map<string, GhanaWorksUser>();
  /** Accounts that can sign in with POST /api/v1/auth/login, by email. */
  private readonly accounts = new Map<
    string,
    { user: GhanaWorksUser; password: string }
  >();
  /** client_credentials tokens (scope users.create). */
  private readonly serverTokens = new Set<string>();
  /** Changes made in GhanaWorks after sign-in, by user id. */
  private readonly userChanges = new Map<number, Partial<GhanaWorksUser>>();
  /** Users whose tokens /auth/me rejects with 401 (e.g. deactivated). */
  private readonly rejectedUsers = new Set<number>();
  /** One-shot failures, per path: the next request gets this answer. */
  private readonly failures = new Map<
    string,
    { status: number; body: unknown }
  >();

  constructor() {
    this.privateKey = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    }).privateKey;
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, resolve));
    const { port } = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${port}`;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  /** What GhanaWorks does after the user signs in on /oauth/authorize. */
  issueCode(user: GhanaWorksUser, codeChallenge: string): string {
    const code = randomUUID();
    this.codes.set(code, {
      user,
      codeChallenge,
      redirectUri: this.redirectUri,
    });
    return code;
  }

  /** The user is edited in GhanaWorks; /auth/me shows it from now on. */
  changeUser(id: number, changes: Partial<GhanaWorksUser>): void {
    this.userChanges.set(id, { ...this.userChanges.get(id), ...changes });
  }

  /** A GhanaWorks account that can sign in with email and password. */
  addAccount(user: GhanaWorksUser, email: string, password: string): void {
    this.accounts.set(email.toLowerCase(), { user, password });
  }

  /** GhanaWorks' global logout: every token of the user stops working. */
  revokeUser(id: number): void {
    for (const [token, owner] of this.accessTokens) {
      if (owner.id === id) this.accessTokens.delete(token);
    }
    for (const [token, owner] of this.refreshTokens) {
      if (owner.id === id) this.refreshTokens.delete(token);
    }
  }

  /** GhanaWorks' /auth/me answers 401 for this user's tokens. */
  rejectUser(id: number): void {
    this.rejectedUsers.add(id);
  }

  /** The next request to `path` fails with `status` (e.g. 429, 503). */
  failNext(path: string, status: number, body: unknown = {}): void {
    this.failures.set(path, { status, body });
  }

  /** Signs a token with GhanaWorks' key (or another `key`). */
  sign(claims: JWTPayload, key: KeyObject = this.privateKey): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      jti: randomUUID(),
      iat: now,
      exp: now + 900,
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: KID })
      .sign(key);
  }

  logoutToken(sub: string, claims: JWTPayload = {}, key?: KeyObject) {
    return this.sign(
      {
        iss: this.baseUrl,
        aud: CLIENT_ID,
        sub,
        exp: Math.floor(Date.now() / 1000) + 300,
        events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
        ...claims,
      },
      key,
    );
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', this.baseUrl);
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];

    const failure = this.failures.get(url.pathname);
    if (failure) {
      this.failures.delete(url.pathname);
      return json(res, failure.status, failure.body);
    }
    if (url.pathname === '/.well-known/jwks.json') {
      const publicJwk = await exportJWK(this.privateKey);
      const { n, e, kty } = publicJwk;
      return json(res, 200, {
        keys: [{ kty, n, e, kid: KID, alg: 'RS256', use: 'sig' }],
      });
    }
    if (url.pathname === '/oauth/token' && req.method === 'POST') {
      return this.token(new URLSearchParams(await body(req)), res);
    }
    if (url.pathname === '/api/v1/auth/me') {
      const user = bearer ? this.accessTokens.get(bearer) : undefined;
      if (!user || this.rejectedUsers.has(user.id)) {
        return json(res, 401, { message: 'Unauthenticated.' });
      }
      if (req.method === 'PATCH') {
        return this.updateMe(user, JSON.parse(await body(req)), res);
      }
      if (req.method === 'POST') {
        // Laravel routes a POST with the form field _method=PATCH as a PATCH.
        const { _method, ...input } = await multipart(req);
        if (_method !== 'PATCH') return json(res, 405, {});
        return this.updateMe(user, input, res);
      }
      return json(res, 200, { ...user, ...this.userChanges.get(user.id) });
    }
    if (url.pathname === '/api/v1/auth/login' && req.method === 'POST') {
      return this.passwordLogin(JSON.parse(await body(req)), res);
    }
    if (url.pathname === '/api/v1/countries' && req.method === 'GET') {
      this.countryRequests += 1;
      return json(res, 200, { data: COUNTRIES });
    }
    if (url.pathname === '/api/v1/users' && req.method === 'POST') {
      if (!bearer || !this.serverTokens.has(bearer)) {
        return json(res, 401, { message: 'Unauthenticated.' });
      }
      const isJson = req.headers['content-type'] === 'application/json';
      return this.createUser(
        isJson ? JSON.parse(await body(req)) : await multipart(req),
        res,
      );
    }
    if (url.pathname === '/api/v1/auth/logout' && req.method === 'POST') {
      const user = bearer ? this.accessTokens.get(bearer) : undefined;
      if (!user) return json(res, 401, {});
      this.logoutCalls.push(String(user.id));
      this.revokeUser(user.id);
      res.writeHead(204).end();
      return;
    }
    json(res, 404, {});
  }

  /** POST /api/v1/auth/login, as GhanaWorks' AuthController::login. */
  private async passwordLogin(
    input: { email?: string; password?: string },
    res: ServerResponse,
  ) {
    const account = this.accounts.get(String(input.email).toLowerCase());
    if (!account || account.password !== input.password) {
      return json(res, 401, { message: 'Invalid email or password.' });
    }
    const user = { ...account.user, ...this.userChanges.get(account.user.id) };
    if (user.status !== 'active') {
      return json(res, 401, { message: 'Account inactive.' });
    }
    const exp = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
    const accessToken = await this.sign({
      aud: LOGIN_CLIENT_ID,
      sub: String(user.id),
      exp,
      scopes: LOGIN_SCOPES,
    });
    this.accessTokens.set(accessToken, account.user);
    json(res, 200, {
      token_type: 'Bearer',
      access_token: accessToken,
      expires_at: new Date(exp * 1000).toISOString(),
      scopes: LOGIN_SCOPES,
      user,
    });
  }

  /** POST /api/v1/users, as GhanaWorks' UserRegistrar::rules(). */
  private createUser(input: Record<string, unknown>, res: ServerResponse) {
    const errors: Record<string, string[]> = {};
    for (const field of [
      'fname',
      'lname',
      'email',
      'phone',
      'country',
      'password',
      'password_confirmation',
    ]) {
      if (input[field] === undefined || input[field] === '') {
        errors[field] = [`The ${field} field is required.`];
      }
    }
    const email = (
      typeof input.email === 'string' ? input.email : ''
    ).toLowerCase();
    if (this.accounts.has(email)) {
      errors.email = ['The email has already been taken.'];
    }
    if (input.password !== input.password_confirmation) {
      errors.password_confirmation = [
        'The password confirmation field must match password.',
      ];
    }
    if (Object.keys(errors).length > 0) {
      return validationError(res, errors);
    }

    this.createdUsers.push(input);
    this.nextUserId += 1;
    const imageUrl = input.image ? this.savePicture(input.image) : null;
    const user: GhanaWorksUser = {
      id: this.nextUserId,
      account_type: 'user',
      first_name: String(input.fname),
      last_name: String(input.lname),
      name: `${String(input.fname)} ${String(input.lname)}`,
      email,
      phone: String(input.phone),
      country_id: Number(input.country),
      image_url: imageUrl,
      status: 'active',
    };
    this.addAccount(user, email, String(input.password));
    json(res, 201, {
      id: user.id,
      first_name: user.first_name,
      last_name: user.last_name,
      name: user.name,
      image_url: imageUrl,
    });
  }

  /** Keeps the picture; returns its URL. */
  private savePicture(image: unknown): string {
    this.pictures.push(image as (typeof this.pictures)[number]);
    return `https://ghanaworks.test/pic/upload-${this.pictures.length}.jpg`;
  }

  /** PATCH /api/v1/auth/me, as GhanaWorks' AuthController::updateMe. */
  private updateMe(
    user: GhanaWorksUser,
    input: Record<string, unknown>,
    res: ServerResponse,
  ) {
    if (
      input.phone !== undefined &&
      !/^\d{6,20}$/.test(typeof input.phone === 'string' ? input.phone : '')
    ) {
      return validationError(res, {
        phone: ['The phone field format is invalid.'],
      });
    }
    const changes: Partial<GhanaWorksUser> = {};
    for (const field of [
      'first_name',
      'last_name',
      'phone',
      'country_id',
      'state_id',
      'street_address',
      'postal_code',
    ] as const) {
      if (input[field] !== undefined) {
        (changes as Record<string, unknown>)[field] = input[field];
      }
    }
    if (input.image !== undefined) {
      changes.image_url =
        input.image === null ? null : this.savePicture(input.image);
    }
    const current = { ...user, ...this.userChanges.get(user.id) };
    if (changes.first_name !== undefined || changes.last_name !== undefined) {
      changes.name = `${changes.first_name ?? current.first_name} ${changes.last_name ?? current.last_name}`;
    }
    this.changeUser(user.id, changes);
    json(res, 200, { ...user, ...this.userChanges.get(user.id) });
  }

  private async token(form: URLSearchParams, res: ServerResponse) {
    if (
      form.get('client_id') !== CLIENT_ID ||
      form.get('client_secret') !== CLIENT_SECRET
    ) {
      return json(res, 401, { error: 'invalid_client' });
    }

    if (form.get('grant_type') === 'client_credentials') {
      const token = randomUUID();
      this.serverTokens.add(token);
      this.serverTokensIssued += 1;
      return json(res, 200, {
        token_type: 'Bearer',
        expires_in: 3600,
        access_token: token,
      });
    }

    let user: GhanaWorksUser | undefined;
    if (form.get('grant_type') === 'authorization_code') {
      const pending = this.codes.get(form.get('code') ?? '');
      this.codes.delete(form.get('code') ?? '');
      const challenge = createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url');
      if (
        pending &&
        pending.redirectUri === form.get('redirect_uri') &&
        pending.codeChallenge === challenge
      ) {
        user = pending.user;
      }
    } else if (form.get('grant_type') === 'refresh_token') {
      const token = form.get('refresh_token') ?? '';
      user = this.refreshTokens.get(token);
      this.refreshTokens.delete(token); // rotation: one use only
    }
    if (!user) {
      return json(res, 400, { error: 'invalid_grant' });
    }

    const accessToken = await this.sign({
      aud: CLIENT_ID,
      sub: String(user.id),
    });
    const refreshToken = randomUUID();
    this.accessTokens.set(accessToken, user);
    this.refreshTokens.set(refreshToken, user);
    json(res, 200, {
      token_type: 'Bearer',
      expires_in: 900,
      access_token: accessToken,
      refresh_token: refreshToken,
    });
  }
}

function validationError(
  res: ServerResponse,
  errors: Record<string, string[]>,
) {
  const [first] = Object.values(errors).flat();
  json(res, 422, { message: first, errors });
}

function json(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function body(req: IncomingMessage): Promise<string> {
  let data = '';
  for await (const chunk of req) data += String(chunk);
  return data;
}

/** A multipart body: text fields as strings, files read into memory. */
async function multipart(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const form = await new Response(Buffer.concat(chunks), {
    headers: { 'Content-Type': req.headers['content-type'] ?? '' },
  }).formData();
  const fields: Record<string, unknown> = {};
  for (const [name, value] of form.entries()) {
    fields[name] =
      typeof value === 'string'
        ? value
        : {
            name: value.name,
            type: value.type,
            data: Buffer.from(await value.arrayBuffer()),
          };
  }
  return fields;
}
