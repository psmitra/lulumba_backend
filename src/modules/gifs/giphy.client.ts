import {
  GIPHY_RATINGS,
  type EnvironmentVariables,
  type GiphyRating,
} from '@common/config/env.validation.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const TIMEOUT_MS = 5000;

/** A GIF as GIPHY describes it, reduced to what the app shows. */
export interface GiphyGif {
  id: string;
  title: string | null;
  rating: string;
  /** 200px-wide rendition: right for comments, small to load. */
  url: string;
  mp4Url: string | null;
  stillUrl: string | null;
  width: number | null;
  height: number | null;
}

export interface GiphyPage {
  gifs: GiphyGif[];
  /** Offset of the next page, or null on the last one. */
  nextOffset: number | null;
}

/** GIPHY failed: `status` 0 when unreachable or timed out. */
export class GiphyError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`GIPHY ${path} failed${status ? ` with ${status}` : ''}`);
    this.name = 'GiphyError';
  }
}

// GIPHY never serves past this offset.
const MAX_OFFSET = 4999;

interface RawRendition {
  url?: string;
  mp4?: string;
  width?: string | number;
  height?: string | number;
}

interface RawGif {
  id?: string;
  title?: string;
  rating?: string;
  images?: Record<string, RawRendition | undefined>;
}

interface RawPage {
  data?: RawGif[];
  pagination?: { total_count?: number; count?: number; offset?: number };
}

/** GIPHY's GIF API v1: https://developers.giphy.com/docs/api/endpoint */
@Injectable()
export class GiphyClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  readonly rating: GiphyRating;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.apiKey = config.get('GIPHY_API_KEY', { infer: true });
    this.baseUrl = config
      .get('GIPHY_API_URL', { infer: true })
      .replace(/\/+$/, '');
    this.rating = config.get('GIPHY_RATING', { infer: true });
  }

  /** False when no API key is set: GIF search is off. */
  get isConfigured(): boolean {
    return this.apiKey !== '';
  }

  search(query: string, limit: number, offset: number): Promise<GiphyPage> {
    return this.page('/v1/gifs/search', { q: query, limit, offset });
  }

  trending(limit: number, offset: number): Promise<GiphyPage> {
    return this.page('/v1/gifs/trending', { limit, offset });
  }

  /**
   * One GIF by id, or null when GIPHY has none or its rating is above the
   * configured one (lookups by id are not filtered by GIPHY itself).
   */
  async byId(id: string): Promise<GiphyGif | null> {
    let body: { data?: RawGif };
    try {
      body = (await this.get(`/v1/gifs/${encodeURIComponent(id)}`, {})) as {
        data?: RawGif;
      };
    } catch (error) {
      if (
        error instanceof GiphyError &&
        (error.status === 400 || error.status === 404)
      ) {
        return null;
      }
      throw error;
    }
    const gif = body.data && toGif(body.data);
    return gif && this.allows(gif.rating) ? gif : null;
  }

  private allows(rating: string): boolean {
    const index = (GIPHY_RATINGS as readonly string[]).indexOf(rating);
    return index !== -1 && index <= GIPHY_RATINGS.indexOf(this.rating);
  }

  private async page(
    path: string,
    params: Record<string, string | number>,
  ): Promise<GiphyPage> {
    const body = (await this.get(path, {
      ...params,
      rating: this.rating,
    })) as RawPage;
    const gifs = (body.data ?? [])
      .map(toGif)
      .filter((gif): gif is GiphyGif => !!gif && this.allows(gif.rating));
    const offset = body.pagination?.offset ?? Number(params.offset);
    const count = body.pagination?.count ?? body.data?.length ?? 0;
    const total = body.pagination?.total_count ?? 0;
    const next = offset + count;
    return {
      gifs,
      nextOffset: count > 0 && next < total && next <= MAX_OFFSET ? next : null,
    };
  }

  private async get(
    path: string,
    params: Record<string, string | number>,
  ): Promise<unknown> {
    const url = new URL(`${this.baseUrl}${path}`);
    url.searchParams.set('api_key', this.apiKey);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, String(value));
    }
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GiphyError(0, path);
    }
    if (!response.ok) {
      throw new GiphyError(response.status, path);
    }
    return response.json();
  }
}

function toGif(raw: RawGif): GiphyGif | null {
  const shown = raw.images?.fixed_width;
  if (!raw.id || !shown?.url || !isHttps(shown.url)) return null;
  const still = raw.images?.fixed_width_still?.url;
  return {
    id: raw.id,
    title: raw.title?.trim() || null,
    rating: raw.rating ?? '',
    url: shown.url,
    mp4Url: shown.mp4 && isHttps(shown.mp4) ? shown.mp4 : null,
    stillUrl: still && isHttps(still) ? still : null,
    width: toSize(shown.width),
    height: toSize(shown.height),
  };
}

/** GIPHY sends sizes as strings. */
function toSize(value: string | number | undefined): number | null {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function isHttps(value: string): boolean {
  return value.startsWith('https://');
}
