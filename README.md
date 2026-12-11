<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Project setup

```bash
$ npm install
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Authentication (GhanaWorks SSO)

Users sign in with their GhanaWorks account, in either of two ways:

- **Through GhanaWorks** (OAuth 2.0 Authorization Code + PKCE, per GhanaWorks' *SSO Integration* guide and *Social app SSO hand-off*). Someone already signed in on GhanaWorks gets in without typing anything (`prompt=none`).
- **On our own form** with GhanaWorks email + password (GhanaWorks `POST /api/v1/auth/login`), or by **signing up** here, which creates a GhanaWorks account (GhanaWorks `POST /api/v1/users`, server to server) and signs it in. The account works on GhanaWorks and every portal.

This API is the confidential client; React never sees the client secret, the refresh token or the password-login token's cookie. Only active normal user accounts (`account_type = user`, `status = active`) can sign in.

All routes live under `/api/v1` (e.g. `GET /api/v1/posts`), except `GET /health`. Add a new version per controller or handler with `@Version('2')`.

| Endpoint | Used by | What it does |
|---|---|---|
| `GET /api/v1/auth/login` | Browser link | Redirects to GhanaWorks `/oauth/authorize`. `?prompt=none` signs in silently (no GhanaWorks screen) |
| `GET /api/v1/auth/callback` | GhanaWorks redirect | Exchanges the code, syncs the profile from GhanaWorks' `/api/v1/auth/me`, sets the HttpOnly refresh cookie, redirects to `FRONTEND_URL` (`?auth_error=...` on failure, see below) |
| `POST /api/v1/auth/password-login` | React | `{ email, password }`. Sets the HttpOnly `lumumba_session` cookie and returns `{ accessToken, expiresIn }`. `401`: wrong email or password, or inactive account |
| `POST /api/v1/auth/signup` | React | `{ firstName, lastName, email, phone, countryId, password }`. Creates the GhanaWorks account and signs it in: `201` with `{ signedIn: true, accessToken, expiresIn }`, or `{ signedIn: false }` if the account was created but sign-in failed (show the sign-in form). Send it as multipart with an `image` file to add a profile picture. `400` lists field errors in `error.details`, e.g. `email` already taken |
| `POST /api/v1/auth/refresh` | React | Returns `{ accessToken, expiresIn }` from either session cookie (rotating `lumumba_rt`). Also checks the user with GhanaWorks `/api/v1/auth/me` and refreshes name and photo. Send `credentials: 'include'` and header `X-CSRF-Protection: 1`, also on password-login and signup. |
| `GET /api/v1/auth/me` | React | Current profile |
| `GET` / `PATCH /api/v1/auth/account` | React | The GhanaWorks account details (name, email, phone, country, state, address), and editing them in GhanaWorks (GhanaWorks `PATCH /api/v1/auth/me`) |
| `POST` / `DELETE /api/v1/auth/account/image` | React | Sets (multipart file `image`: JPEG or PNG, at least 600x600, at most 10 MB) or removes the profile picture. Kept by GhanaWorks, cropped to 600x600; the new URL comes back as `imageUrl` and becomes the profile's `avatarUrl` |
| `POST /api/v1/auth/logout` | React | Logs out here, in GhanaWorks and in every portal |
| `POST /api/v1/auth/backchannel-logout` | GhanaWorks | Register this URL as the client's `--logout-url` |

`GET /api/v1/countries` (no sign-in needed) lists GhanaWorks' countries with their flags and national anthem (`anthemUrl`, an MP3 on GhanaWorks); each `id` is the `countryId` for signup and account. It is cached for an hour, and the last list is served while GhanaWorks is down.

React keeps the access token in memory and sends `Authorization: Bearer <token>`. Every route needs it unless marked `@Public()`. Tokens are verified with GhanaWorks' JWKS, and tokens issued before the user's last logout are rejected. A token whose `aud` is `GHANAWORKS_CLIENT_ID` came from the GhanaWorks sign-in; any other token is only accepted if our password login or signup issued it (recorded in `login_sessions`). Those tokens last 30 days with no refresh token, and GhanaWorks sends us no back-channel logout for them, so they are re-checked with GhanaWorks `/api/v1/auth/me` at most once a minute: a logout on GhanaWorks or another portal ends them here within a minute.

**On app load React calls `POST /api/v1/auth/refresh`** (this is the hand-off's "gate the app on `/auth/me`"):

- `200`: signed in, render the app.
- `401`: signed out, disabled or not allowed. The cookie is cleared; show the sign-in.
- `503`: GhanaWorks is busy or down. The session is kept; retry shortly.

`auth_error` values on the frontend URL after a failed login:

| Code | Meaning |
|---|---|
| `login_required` | `prompt=none` and the user isn't signed in to GhanaWorks |
| `access_denied` | The user declined, or GhanaWorks refused |
| `account_not_allowed` | Not an active normal user account, or the social profile is disabled |
| `invalid_client` | Configuration: wrong client id/secret or redirect URL |
| `rate_limited` | GhanaWorks rate limit (429); try again shortly |
| `ghanaworks_unavailable` | GhanaWorks is down or unreachable |
| `login_failed` | Anything else (bad state, expired or reused code) |

Login requests the scopes `profile profile.write users.read favorites.read favorites.write` (override with `GHANAWORKS_SCOPES`). `profile.write` is for `PATCH /auth/account`; sessions from before it was added get `403` there until the user signs in again. Signup needs our client to be allowed the `client_credentials` grant with scope `users.create`. Password login and signup are rate limited to `AUTH_THROTTLE_LIMIT` (default 10) per minute per IP.

Testing the API without a frontend: set `DEV_SHOW_TOKENS=true` in `.env` and open `/api/v1/auth/login` in a browser that is signed in to GhanaWorks. Instead of redirecting to `FRONTEND_URL`, the callback shows your access token, refresh token, decoded claims and profile as JSON. Use the access token in Swagger (`/docs` → Authorize), Postman or curl; it lasts 15 minutes, then open `/api/v1/auth/login` again. The app refuses to start with it when `APP_ENV=production`.

**Which frontends may use the API** depends on `APP_ENV`:

| `APP_ENV` | Allowed origins (CORS, `/auth/refresh`, `return_to`) | Refresh cookie |
|---|---|---|
| `production` | `FRONTEND_URL` only | `SameSite=Strict` |
| anything else (`development`, `test`, `staging`) | any origin | `SameSite=None; Secure` |

So a frontend on a laptop can use a hosted staging server. It signs in with `/api/v1/auth/login?return_to=http://localhost:5173` and lands back on localhost. The server must use HTTPS, and the developer should use Chrome, since Safari and Firefox block cross-site cookies. Outside production any website can use a signed-in user's session on that server, so never point real users at a non-production API. In production, `return_to` only accepts URLs on `FRONTEND_URL`.

## Media processing (FFmpeg)

Uploads stay the main file. In the background, a worker using FFmpeg (installed in the Docker image) makes copies, queued in `video_processing_jobs`:

| Upload | Copies |
|---|---|
| Video | A JPEG preview frame, at most 720px, to show before the video loads (`thumbnailUrl`, made first); a watermarked copy at full size (`watermarkedUrl`, "Download with watermark"); and clean 360p / 480p / 720p copies up to the video's own size, never enlarged (`qualities`) |
| Photo | A watermarked JPEG, longest side 1080px, turned upright from the EXIF orientation (`watermarkedUrl`) |
| Document (script) | The same PDF or Word file with the watermark on every page (`watermarkedUrl`). Password-protected files can't be watermarked; their job fails and only the original is offered |

The watermark is the logo (`WATERMARK_LOGO_PATH`) and the creator's @username. Copies don't count toward the storage quota, can't be attached to posts, and are deleted with their original. `WATERMARK_ENABLED`, `VIDEO_RENDITIONS_ENABLED` and `VIDEO_THUMBNAILS_ENABLED` turn each kind off. `WATERMARK_WORKER_ENABLED=false` only queues jobs, for API servers when a separate process runs the worker. Videos uploaded before thumbnails and renditions existed have neither until they are backfilled. The FFmpeg in Debian may not decode HEIC, AVIF or JXL photos; their jobs fail and the photo is shown without a watermarked copy.

## GIFs in comments (GIPHY)

Comments and replies take text, a GIF or both. The GIF is either picked from GIPHY through `GET /api/v1/gifs/search` and `/gifs/trending` (sent as `gif: { giphyId }`), or the user's own `.gif` uploaded with `POST /media/uploads` (sent as `gif: { mediaId }`). The server looks the GIF up itself and stores its URLs; clients never send URLs. An uploaded GIF can't be deleted while a comment shows it.

Set `GIPHY_API_KEY` to a **production** key from [developers.giphy.com](https://developers.giphy.com) (beta keys allow 100 calls an hour). `GIPHY_RATING` (default `pg-13`) is the highest rating searched and accepted. Without a key, GIF search and GIPHY GIFs answer `503`; uploaded GIFs still work. Search results are cached for 10 minutes per server. GIPHY requires the app to show "Powered by GIPHY" with the picker.

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Observability

In production applications, observability is essential for understanding how your system behaves, detecting issues early, and maintaining reliable performance.

[NestJS Observe](https://observe.nestjs.com) automatically instruments your NestJS application, giving you deep visibility into your system with minimal setup:

- **Distributed tracing:** Follow requests across services and understand how they flow through your system.
- **Waterfall analysis:** Visualize request execution and identify slow operations, bottlenecks, and unexpected delays.
- **Performance analysis:** Analyze application performance in real time and quickly pinpoint areas that need optimization.
- **Metrics:** Track key application and infrastructure metrics to understand system health and performance trends.
- **Logging:** Centralize and correlate logs with traces and other telemetry to make debugging easier.
- **Error tracking:** Detect errors quickly and investigate their root causes with the surrounding context.
- **SLA monitoring:** Track service-level objectives and identify when your application is approaching or exceeding defined thresholds.
- **Alarms and alerts:** Set up alerts for critical errors, performance degradation, SLA violations, and other anomalies so your team can react quickly.

This project is already instrumented. To connect it, run this and approve the code it prints at [observe.nestjs.com/link](https://observe.nestjs.com/link) - signing up for free if you have no account:

```bash
$ npx @nestjs/observe link
```

It writes the app key and secret into `.env` and makes every `nest start` script (`start`, `start:dev`, `start:debug`) load it. In production, set `OBSERVE_APP_KEY` and `OBSERVE_APP_SECRET` in the environment instead.

Or do it by hand: create an application and an API key at [observe.nestjs.com](https://observe.nestjs.com), and set the pair as `OBSERVE_APP_KEY` and `OBSERVE_APP_SECRET` in the environment the app runs in.

The free plan needs no payment details and covers 300,000 events a month. You can also browse the [live demo](https://www.observe-demo.nestjs.com/dashboard) first - the whole dashboard over a busy service's data, with nothing to install.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Auto-instrument your application with [NestJS Observe](https://observe.nestjs.com). Distributed tracing, metrics, and logging made easy. Error tracking and performance monitoring for your NestJS applications.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
