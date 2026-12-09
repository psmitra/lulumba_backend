import { plainToInstance, Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  isIP,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  Min,
  ValidateBy,
  validateSync,
} from 'class-validator';
import { Environment } from '../enums/environment.enum.js';
import { AppLogLevel } from '../enums/log-level.enum.js';
import { StorageDriver } from '../enums/storage-driver.enum.js';

const URL_OPTIONS = { require_tld: false, require_protocol: true };

/** GIPHY content ratings, mildest first. */
export const GIPHY_RATINGS = ['g', 'pg', 'pg-13', 'r'] as const;
export type GiphyRating = (typeof GIPHY_RATINGS)[number];

// The user-login scopes granted in GhanaWorks' Social app hand-off, plus
// profile.write for PATCH /auth/account.
const DEFAULT_GHANAWORKS_SCOPES =
  'profile profile.write users.read favorites.read favorites.write';

export class EnvironmentVariables {
  @IsString()
  @IsNotEmpty()
  APP_NAME: string = 'Lumumba';

  @IsEnum(Environment)
  APP_ENV: Environment = Environment.Development;

  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(65535)
  APP_PORT: number = 3000;

  // Full MongoDB connection string, including credentials and database, e.g.
  // `mongodb://user:pass@host:27017/lulumba?authSource=admin` or
  // `mongodb+srv://user:pass@cluster0.xxxxx.mongodb.net/lulumba`. Special
  // characters in the password must be URL-encoded.
  @IsString()
  @Matches(/^mongodb(\+srv)?:\/\/\S+$/, {
    message:
      'MONGODB_URI must be a connection string starting with mongodb:// or mongodb+srv://',
  })
  MONGODB_URI: string;

  // Comma-separated DNS servers for SRV lookups, e.g. `8.8.8.8,1.1.1.1`. Only
  // needed when Node's default resolver can't resolve `mongodb+srv` records.
  // Kept as a string: ConfigModule copies only string values into process.env,
  // which main.ts reads before Nest starts.
  @Transform(({ value }) => emptyToUndefined(value))
  @IsOptional()
  @ValidateBy({
    name: 'isIpList',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' &&
        value.split(',').every((server) => isIP(server.trim())),
      defaultMessage: () =>
        'MONGODB_DNS_SERVERS must be a comma-separated list of IP addresses',
    },
  })
  MONGODB_DNS_SERVERS?: string;

  @IsEnum(AppLogLevel)
  LOG_LEVEL: AppLogLevel = AppLogLevel.Log;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  LOG_JSON: boolean = false;

  // ---- GhanaWorks SSO (OAuth 2.0 client) --------------------------------

  // GhanaWorks base URL, e.g. `https://ghanaworks.com`. Also the expected
  // `iss` of back-channel logout tokens.
  @IsUrl(URL_OPTIONS)
  GHANAWORKS_URL: string;

  @IsString()
  @IsNotEmpty()
  GHANAWORKS_CLIENT_ID: string;

  @IsString()
  @IsNotEmpty()
  GHANAWORKS_CLIENT_SECRET: string;

  // This API's /auth/callback, exactly as registered with GhanaWorks.
  @IsUrl(URL_OPTIONS)
  GHANAWORKS_REDIRECT_URI: string;

  // Space-separated scopes requested at login. `profile` is required for
  // /api/v1/auth/me; the rest are what GhanaWorks granted this client.
  @Transform(({ value }) =>
    typeof value === 'string' && value.trim() !== ''
      ? value.trim().split(/\s+/).join(' ')
      : DEFAULT_GHANAWORKS_SCOPES,
  )
  @Matches(/(^|\s)profile(\s|$)/, {
    message: 'GHANAWORKS_SCOPES must include profile',
  })
  GHANAWORKS_SCOPES: string = DEFAULT_GHANAWORKS_SCOPES;

  // The React app. Users land here after login; it is also the only origin
  // allowed by CORS.
  @IsUrl(URL_OPTIONS)
  FRONTEND_URL: string;

  // Browsers accept Secure cookies on http://localhost, so keep this on.
  @IsOptional()
  @Transform(({ value }) => value !== 'false' && value !== false)
  @IsBoolean()
  COOKIE_SECURE: boolean = true;

  // Number of reverse proxies in front of the API (real client IP/protocol).
  @Transform(({ value }) => (value === undefined ? 0 : Number(value)))
  @IsInt()
  @Min(0)
  TRUST_PROXY_HOPS: number = 0;

  // Requests per minute per IP.
  @Transform(({ value }) => (value === undefined ? 120 : Number(value)))
  @IsInt()
  @Min(1)
  THROTTLE_LIMIT: number = 120;

  // Email + password sign-in and sign-up attempts per minute per IP.
  @Transform(({ value }) => (value === undefined ? 10 : Number(value)))
  @IsInt()
  @Min(1)
  AUTH_THROTTLE_LIMIT: number = 10;

  // ---- File storage ------------------------------------------------------

  // Which provider stores uploaded files. Its own settings (e.g. FTP_*) are
  // validated by that provider at startup.
  @IsEnum(StorageDriver)
  STORAGE_DRIVER: StorageDriver;

  // Upload size limits per file kind, in megabytes.
  @Transform(({ value }) => (value === undefined ? 10 : Number(value)))
  @IsInt()
  @Min(1)
  STORAGE_MAX_IMAGE_MB: number = 10;

  @Transform(({ value }) => (value === undefined ? 200 : Number(value)))
  @IsInt()
  @Min(1)
  STORAGE_MAX_VIDEO_MB: number = 200;

  @Transform(({ value }) => (value === undefined ? 20 : Number(value)))
  @IsInt()
  @Min(1)
  STORAGE_MAX_DOCUMENT_MB: number = 20;

  // Total size of one user's active uploads, in megabytes.
  @Transform(({ value }) => (value === undefined ? 2048 : Number(value)))
  @IsInt()
  @Min(1)
  STORAGE_USER_QUOTA_MB: number = 2048;

  // ---- Media processing: watermarks and video qualities (FFmpeg) ---------

  // Every uploaded video and photo gets a watermarked copy (logo +
  // @username) for "Download with watermark". Off: no copies are made and
  // the download endpoint answers `unavailable`.
  @IsOptional()
  @Transform(({ value }) => value !== 'false' && value !== false)
  @IsBoolean()
  WATERMARK_ENABLED: boolean = true;

  // Clean 360p / 480p / 720p copies of every uploaded video (up to its own
  // size), so the app can play a smaller one on slow connections.
  @IsOptional()
  @Transform(({ value }) => value !== 'false' && value !== false)
  @IsBoolean()
  VIDEO_RENDITIONS_ENABLED: boolean = true;

  // A JPEG preview frame of every uploaded video (`thumbnailUrl`), so lists
  // can show it without loading the video.
  @IsOptional()
  @Transform(({ value }) => value !== 'false' && value !== false)
  @IsBoolean()
  VIDEO_THUMBNAILS_ENABLED: boolean = true;

  // Run the FFmpeg worker in this process. Turn off on API servers when a
  // separate worker process makes the copies; jobs still get queued.
  @IsOptional()
  @Transform(({ value }) => value !== 'false' && value !== false)
  @IsBoolean()
  WATERMARK_WORKER_ENABLED: boolean = true;

  // Executables; a bare name is looked up on PATH.
  @Transform(({ value }) => emptyToUndefined(value) ?? 'ffmpeg')
  @IsString()
  FFMPEG_PATH: string = 'ffmpeg';

  @Transform(({ value }) => emptyToUndefined(value) ?? 'ffprobe')
  @IsString()
  FFPROBE_PATH: string = 'ffprobe';

  // Optional PNG (transparent background) drawn left of the text.
  @Transform(({ value }) => emptyToUndefined(value))
  @IsOptional()
  @IsString()
  WATERMARK_LOGO_PATH?: string;

  // Optional .ttf/.otf for the text; FFmpeg's default font otherwise.
  @Transform(({ value }) => emptyToUndefined(value))
  @IsOptional()
  @IsString()
  WATERMARK_FONT_PATH?: string;

  // Jobs (videos or photos) processed at the same time by this process.
  // Encoding is CPU-heavy.
  @Transform(({ value }) => (value === undefined ? 1 : Number(value)))
  @IsInt()
  @Min(1)
  @Max(8)
  WATERMARK_CONCURRENCY: number = 1;

  // One FFmpeg run is stopped after this long and retried.
  @Transform(({ value }) => (value === undefined ? 30 : Number(value)))
  @IsInt()
  @Min(1)
  WATERMARK_TIMEOUT_MINUTES: number = 30;

  // Tries per job before it is marked failed.
  @Transform(({ value }) => (value === undefined ? 3 : Number(value)))
  @IsInt()
  @Min(1)
  @Max(10)
  WATERMARK_MAX_ATTEMPTS: number = 3;

  // ---- GIFs in comments (GIPHY search) ------------------------------------

  // API key from https://developers.giphy.com (a production key: beta keys
  // allow 100 calls an hour). Empty: GIF search is off; uploaded GIFs still
  // work in comments.
  @Transform(({ value }) => emptyToUndefined(value) ?? '')
  @IsString()
  GIPHY_API_KEY: string = '';

  @Transform(({ value }) => emptyToUndefined(value) ?? 'https://api.giphy.com')
  @IsUrl(URL_OPTIONS)
  GIPHY_API_URL: string = 'https://api.giphy.com';

  // Highest content rating shown and accepted: g, pg, pg-13 or r.
  @Transform(({ value }) => emptyToUndefined(value) ?? 'pg-13')
  @IsIn(GIPHY_RATINGS)
  GIPHY_RATING: GiphyRating = 'pg-13';

  // Development only: after the GhanaWorks login, /auth/callback shows the
  // access and refresh tokens as JSON instead of redirecting to FRONTEND_URL,
  // so the API can be tested without a frontend. Refused in production.
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  DEV_SHOW_TOKENS: boolean = false;
}

/**
 * Used by ConfigModule.forRoot({ validate }). Fails fast at startup with every
 * invalid variable listed, without echoing the values (they may be secrets).
 */
export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const validated = plainToInstance(EnvironmentVariables, config);
  const errors = validateSync(validated, { skipMissingProperties: false });

  if (
    validated.DEV_SHOW_TOKENS &&
    validated.APP_ENV === Environment.Production
  ) {
    throw new Error('DEV_SHOW_TOKENS must not be true when APP_ENV=production');
  }
  if (errors.length > 0) {
    const details = errors
      .map((error) => Object.values(error.constraints ?? {}).join(', '))
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  return validated;
}

// `KEY=` in a .env file means "not set" for optional variables.
function emptyToUndefined(value: unknown): unknown {
  return value === '' ? undefined : value;
}
