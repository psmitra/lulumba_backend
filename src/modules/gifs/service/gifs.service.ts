import { GifSource } from '@app-types/comment.types.js';
import { MediaType } from '@app-types/media.types.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { StorageService } from '@common/services/storage.service.js';
import { MediaRepository } from '@database/repositories/media.repository.js';
import type { CommentGif } from '@database/schemas/comment.schema.js';
import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import type { GifDto, GifInputDto, GifPageDto } from '../dto/gif.dto.js';
import { GiphyClient, GiphyError, type GiphyPage } from '../giphy.client.js';

const GIF_MIME_TYPE = 'image/gif';
// Search results change slowly; caching saves GIPHY calls (and rate limit).
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 500;

/**
 * GIFs for comments: GIPHY search (through this API, so the key stays on
 * the server and results are rating-filtered), and turning a comment's
 * `gif` input into what is stored, whether it comes from GIPHY or is the
 * author's own upload.
 */
@Injectable()
export class GifsService {
  private readonly cache = new Map<
    string,
    { page: GifPageDto; expires: number }
  >();

  constructor(
    private readonly giphy: GiphyClient,
    private readonly media: MediaRepository,
    private readonly storage: StorageService,
    private readonly logger: AppLogger,
  ) {}

  search(query: string, limit: number, offset: number): Promise<GifPageDto> {
    return this.cached(`search:${query.toLowerCase()}:${limit}:${offset}`, () =>
      this.giphy.search(query, limit, offset),
    );
  }

  trending(limit: number, offset: number): Promise<GifPageDto> {
    return this.cached(`trending:${limit}:${offset}`, () =>
      this.giphy.trending(limit, offset),
    );
  }

  /** What to store for a comment's GIF; 400 when it can't be used. */
  async resolve(input: GifInputDto, authorId: string): Promise<CommentGif> {
    if (!!input.giphyId === !!input.mediaId) {
      throw new BadRequestException('Give either gif.giphyId or gif.mediaId');
    }
    return input.giphyId
      ? this.resolveGiphy(input.giphyId)
      : this.resolveUpload(input.mediaId!, authorId);
  }

  /** The GIF as the API shows it; null if its file can't be served. */
  present(gif: CommentGif | null | undefined): GifDto | null {
    if (!gif) return null;
    if (gif.source === GifSource.Giphy) {
      if (!gif.url) return null;
      return {
        source: GifSource.Giphy,
        giphyId: gif.giphyId ?? null,
        mediaId: null,
        url: gif.url,
        mp4Url: gif.mp4Url ?? null,
        stillUrl: gif.stillUrl ?? null,
        width: gif.width ?? null,
        height: gif.height ?? null,
        title: gif.title ?? null,
      };
    }
    const url = gif.storageKey ? this.storage.getUrl(gif.storageKey) : null;
    if (!url) return null;
    return {
      source: GifSource.Upload,
      giphyId: null,
      mediaId: gif.mediaId?.toString() ?? null,
      url,
      mp4Url: null,
      stillUrl: null,
      width: gif.width ?? null,
      height: gif.height ?? null,
      title: null,
    };
  }

  private async resolveGiphy(giphyId: string): Promise<CommentGif> {
    this.assertSearchOn();
    let gif;
    try {
      gif = await this.giphy.byId(giphyId);
    } catch (error) {
      throw this.unavailable(error);
    }
    if (!gif) throw new BadRequestException('GIF not found');
    return {
      source: GifSource.Giphy,
      giphyId: gif.id,
      url: gif.url,
      mp4Url: gif.mp4Url ?? undefined,
      stillUrl: gif.stillUrl ?? undefined,
      title: gif.title ?? undefined,
      width: gif.width ?? undefined,
      height: gif.height ?? undefined,
    };
  }

  private async resolveUpload(
    mediaId: string,
    authorId: string,
  ): Promise<CommentGif> {
    const [media] = await this.media.findReadyOwnedByIds([mediaId], authorId);
    if (!media) {
      throw new BadRequestException('GIF not found, not yours or not ready');
    }
    if (
      media.mediaType !== MediaType.Image ||
      media.mimeType !== GIF_MIME_TYPE
    ) {
      throw new BadRequestException('Only a .gif file can be a comment GIF');
    }
    return {
      source: GifSource.Upload,
      mediaId: new Types.ObjectId(media.id),
      storageKey: media.storageKey,
      width: media.width,
      height: media.height,
    };
  }

  private async cached(
    key: string,
    load: () => Promise<GiphyPage>,
  ): Promise<GifPageDto> {
    this.assertSearchOn();
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit && hit.expires > now) return hit.page;

    let result: GiphyPage;
    try {
      result = await load();
    } catch (error) {
      throw this.unavailable(error);
    }
    const page: GifPageDto = {
      items: result.gifs.map((gif) => ({
        source: GifSource.Giphy,
        giphyId: gif.id,
        mediaId: null,
        url: gif.url,
        mp4Url: gif.mp4Url,
        stillUrl: gif.stillUrl,
        width: gif.width,
        height: gif.height,
        title: gif.title,
      })),
      nextOffset: result.nextOffset,
    };
    this.cache.delete(key);
    this.cache.set(key, { page, expires: now + CACHE_TTL_MS });
    // Map keeps insertion order: the first key is the oldest.
    while (this.cache.size > CACHE_MAX_ENTRIES) {
      this.cache.delete(this.cache.keys().next().value!);
    }
    return page;
  }

  private assertSearchOn(): void {
    if (!this.giphy.isConfigured) {
      throw new ServiceUnavailableException('GIF search is not available');
    }
  }

  private unavailable(error: unknown): ServiceUnavailableException {
    if (!(error instanceof GiphyError)) throw error;
    this.logger.warn(`${error.message}`, GifsService.name);
    return new ServiceUnavailableException(
      'GIF search is not available right now; try again later',
    );
  }
}
