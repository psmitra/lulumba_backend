import {
  MediaStatus,
  MediaType,
  MediaVariant,
  type MediaEntity,
} from '@app-types/media.types.js';
import {
  VideoJobType,
  type VideoProcessingJobEntity,
} from '@app-types/video-processing-job.types.js';
import type { EnvironmentVariables } from '@common/config/env.validation.js';
import { AppLogger } from '@common/logger/logger.service.js';
import {
  generateKey,
  StorageService,
} from '@common/services/storage.service.js';
import { StorageError } from '@common/storage/storage.errors.js';
import { StorageFolder } from '@common/storage/storage.types.js';
import { MediaRepository } from '@database/repositories/media.repository.js';
import { ProfileRepository } from '@database/repositories/profile.repository.js';
import { VideoProcessingJobRepository } from '@database/repositories/video-processing-job.repository.js';
import {
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { DOCUMENT_KINDS, stampDocument } from './document-watermark.js';
import { FfmpegError, isAvailable, probe, probeImage, run } from './ffmpeg.js';
import {
  fitWithin,
  isSideways,
  orientationFilters,
  readExifOrientation,
} from './image-orientation.js';
import {
  buildRenditionArgs,
  planRenditions,
  renditionFileName,
} from './renditions.js';
import {
  buildThumbnailArgs,
  THUMBNAIL_MAX_SIDE,
  thumbnailSeekSeconds,
} from './thumbnail.js';
import {
  buildBadgeArgs,
  buildImageWatermarkArgs,
  buildWatermarkArgs,
  BADGE_FRAME,
  watermarkedFileName,
  type WatermarkDrawing,
} from './watermark-filter.js';

// How often to look for queued jobs when idle.
const POLL_MS = 3_000;
// How often to requeue jobs left in Processing by a crashed process.
const SWEEP_MS = 5 * 60_000;
/** Longest side of a photo's watermarked copy, in pixels. */
const IMAGE_MAX_SIDE = 1080;
/** A document that takes longer than this to stamp is given up on. */
const DOCUMENT_TIMEOUT_MS = 3 * 60_000;

// Fonts tried when WATERMARK_FONT_PATH is not set: FFmpeg's own default
// needs fontconfig, which Windows builds often lack.
const FALLBACK_FONTS = [
  'C:/Windows/Fonts/arialbd.ttf',
  'C:/Windows/Fonts/arial.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/ttf-dejavu/DejaVuSans-Bold.ttf',
  '/Library/Fonts/Arial Bold.ttf',
  '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
];

/** Extension the downloaded original is saved with, so FFmpeg reads it. */
const INPUT_EXTENSION: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/apng': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/jxl': 'jxl',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  ...DOCUMENT_KINDS,
};

/** The original each job type works on. */
const SOURCE_TYPE: Record<VideoJobType, MediaType> = {
  [VideoJobType.Watermark]: MediaType.Video,
  [VideoJobType.Renditions]: MediaType.Video,
  [VideoJobType.ImageWatermark]: MediaType.Image,
  [VideoJobType.DocumentWatermark]: MediaType.Document,
  [VideoJobType.Thumbnail]: MediaType.Video,
};

/** A failed try; `retry` says whether trying again can help. */
class JobFailure extends Error {
  constructor(
    readonly code: string,
    readonly retry: boolean,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Makes the files generated from each upload, one job at a time per
 * WATERMARK_CONCURRENCY slot:
 * - `watermark`: full-size watermarked MP4 of a video ("Download with
 *   watermark");
 * - `renditions`: clean 360p / 480p / 720p MP4s of a video, up to its own
 *   size, for slower connections;
 * - `image_watermark`: watermarked JPEG of a photo, at most 1080px;
 * - `document_watermark`: PDF or Word document, watermarked on every page;
 * - `thumbnail`: JPEG preview of a video, at most 720px, stored as the
 *   video's own `thumbnailKey`.
 *
 * Jobs live in MongoDB (`video_processing_jobs`), so they survive restarts,
 * and claiming is atomic, so several API instances can each run a worker
 * without doing the same job twice. The original file is never changed:
 * every copy is a new `media` record (`sourceMediaId` = the original).
 */
@Injectable()
export class MediaProcessingWorker
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly enabled: boolean;
  private readonly ffmpeg: string;
  private readonly ffprobe: string;
  private readonly concurrency: number;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly configuredLogo?: string;
  private readonly configuredFont?: string;
  private readonly title: string;
  private readonly storageDriver: string;

  private logo: string | null = null;
  private font: string | null = null;
  private pollTimer?: NodeJS.Timeout;
  private sweepTimer?: NodeJS.Timeout;
  private claiming = false;
  private stopping = false;
  private readonly running = new Map<string, AbortController>();

  constructor(
    private readonly jobs: VideoProcessingJobRepository,
    private readonly media: MediaRepository,
    private readonly profiles: ProfileRepository,
    private readonly storage: StorageService,
    private readonly logger: AppLogger,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.enabled =
      config.get('WATERMARK_WORKER_ENABLED', { infer: true }) &&
      (config.get('WATERMARK_ENABLED', { infer: true }) ||
        config.get('VIDEO_RENDITIONS_ENABLED', { infer: true }) ||
        config.get('VIDEO_THUMBNAILS_ENABLED', { infer: true }));
    this.ffmpeg = config.get('FFMPEG_PATH', { infer: true });
    this.ffprobe = config.get('FFPROBE_PATH', { infer: true });
    this.concurrency = config.get('WATERMARK_CONCURRENCY', { infer: true });
    this.timeoutMs =
      config.get('WATERMARK_TIMEOUT_MINUTES', { infer: true }) * 60_000;
    this.maxAttempts = config.get('WATERMARK_MAX_ATTEMPTS', { infer: true });
    this.configuredLogo = config.get('WATERMARK_LOGO_PATH', { infer: true });
    this.configuredFont = config.get('WATERMARK_FONT_PATH', { infer: true });
    this.title = config.get('APP_NAME', { infer: true });
    this.storageDriver = config.get('STORAGE_DRIVER', { infer: true });
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.enabled) {
      return;
    }
    const [hasFfmpeg, hasFfprobe] = await Promise.all([
      isAvailable(this.ffmpeg),
      isAvailable(this.ffprobe),
    ]);
    if (!hasFfmpeg || !hasFfprobe) {
      this.logger.warn(
        `Media processing worker not started: ${hasFfmpeg ? '' : `"${this.ffmpeg}" `}` +
          `${hasFfprobe ? '' : `"${this.ffprobe}" `}not found. Install FFmpeg ` +
          'or set FFMPEG_PATH / FFPROBE_PATH. Uploads keep working; their ' +
          'watermark and quality jobs wait in the queue until a worker runs.',
        MediaProcessingWorker.name,
      );
      return;
    }
    this.logo = this.resolveFile('WATERMARK_LOGO_PATH', this.configuredLogo);
    this.font =
      this.resolveFile('WATERMARK_FONT_PATH', this.configuredFont) ??
      FALLBACK_FONTS.find((path) => existsSync(path)) ??
      null;

    await this.sweep();
    this.pollTimer = setInterval(() => void this.fill(), POLL_MS).unref();
    this.sweepTimer = setInterval(() => void this.sweep(), SWEEP_MS).unref();
    this.logger.log(
      `Media processing worker started (${this.concurrency} at a time)`,
      MediaProcessingWorker.name,
    );
    void this.fill();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    clearInterval(this.pollTimer);
    clearInterval(this.sweepTimer);
    // Interrupted jobs go back to the queue for the next start.
    for (const controller of this.running.values()) {
      controller.abort();
    }
    await Promise.all(
      [...this.running.keys()].map((id) =>
        this.jobs.markForRetry(id, 'interrupted').catch(() => false),
      ),
    );
  }

  /** Claims jobs until every slot is busy or the queue is empty. */
  private async fill(): Promise<void> {
    if (this.claiming) return;
    this.claiming = true;
    try {
      while (!this.stopping && this.running.size < this.concurrency) {
        const job = await this.jobs.claimNextQueued();
        if (!job) break;
        const controller = new AbortController();
        this.running.set(job.id, controller);
        void this.process(job, controller.signal).finally(() => {
          this.running.delete(job.id);
          void this.fill();
        });
      }
    } catch (error) {
      this.logger.error(
        `Could not claim a processing job: ${(error as Error).message}`,
        undefined,
        MediaProcessingWorker.name,
      );
    } finally {
      this.claiming = false;
    }
  }

  private async process(
    job: VideoProcessingJobEntity,
    signal: AbortSignal,
  ): Promise<void> {
    const started = Date.now();
    const what = `${job.jobType} of media ${job.sourceMediaId.toString()}`;
    try {
      const output = await this.runJob(job, signal);
      await this.jobs.markCompleted(job.id, output?.id);
      this.logger.log(
        `Made ${what} in ${Math.round((Date.now() - started) / 1000)}s`,
        MediaProcessingWorker.name,
      );
    } catch (error) {
      if (signal.aborted) {
        return; // shutdown; onApplicationShutdown requeues it
      }
      const failure =
        error instanceof JobFailure
          ? error
          : new JobFailure('internal_error', true, (error as Error).message);
      const retry = failure.retry && job.attempts < this.maxAttempts;
      this.logger.error(
        `Job ${job.id} (${what}, try ${job.attempts}/${this.maxAttempts}) ` +
          `failed: ${failure.code}: ${failure.message}` +
          (retry ? '; will retry' : ''),
        undefined,
        MediaProcessingWorker.name,
      );
      await (
        retry
          ? this.jobs.markForRetry(job.id, failure.code)
          : this.jobs.markFailed(job.id, failure.code)
      ).catch(() => false);
    }
  }

  /** Does the job; resolves with the media record to report as its output. */
  private async runJob(
    job: VideoProcessingJobEntity,
    signal: AbortSignal,
  ): Promise<MediaEntity | undefined> {
    if (job.attempts > this.maxAttempts) {
      throw new JobFailure(
        job.failureCode ?? 'too_many_attempts',
        false,
        'Gave up after the maximum number of tries',
      );
    }
    const expectedType = SOURCE_TYPE[job.jobType];
    if (!expectedType) {
      throw new JobFailure('unknown_job', false, `Unknown job ${job.jobType}`);
    }
    const sourceId = job.sourceMediaId.toString();
    const source = await this.media.findActiveById(sourceId);
    if (
      !source ||
      source.status !== MediaStatus.Ready ||
      source.mediaType !== expectedType
    ) {
      throw new JobFailure('source_missing', false, 'The original is gone');
    }

    if (job.jobType === VideoJobType.Thumbnail && source.thumbnailKey) {
      return undefined; // made by an earlier try
    }
    if (
      job.jobType === VideoJobType.Watermark ||
      job.jobType === VideoJobType.ImageWatermark ||
      job.jobType === VideoJobType.DocumentWatermark
    ) {
      // A copy from an earlier try that was saved but not marked completed.
      const existing = await this.media.findDerivative(
        sourceId,
        MediaVariant.Watermarked,
      );
      if (existing) {
        return existing;
      }
    }

    const dir = await mkdtemp(join(tmpdir(), 'lulumba-media-'));
    try {
      const inputFile = `input.${INPUT_EXTENSION[source.mimeType] ?? 'bin'}`;
      await this.storageStep(() =>
        this.storage.downloadTo(source.storageKey, join(dir, inputFile)),
      );
      const context = { job, source, dir, inputFile, signal };
      switch (job.jobType) {
        case VideoJobType.Renditions:
          return await this.makeRenditions(context);
        case VideoJobType.ImageWatermark:
          return await this.makeImageWatermark(context);
        case VideoJobType.DocumentWatermark:
          return await this.makeDocumentWatermark(context);
        case VideoJobType.Thumbnail:
          await this.makeThumbnail(context);
          return undefined;
        default:
          return await this.makeVideoWatermark(context);
      }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Full-size watermarked MP4 ("Download with watermark"). */
  private async makeVideoWatermark(context: JobContext): Promise<MediaEntity> {
    const { job, source, dir, inputFile, signal } = context;
    const info = await probe(this.ffprobe, join(dir, inputFile), {
      signal,
    }).catch((error: Error) => {
      throw new JobFailure('probe_failed', false, error.message);
    });

    const drawing = await this.prepareDrawing(job, source, dir, info);
    await this.encode(
      buildWatermarkArgs({
        ...drawing,
        inputFile,
        outputFile: 'output.mp4',
      }),
      dir,
      signal,
      true,
    );
    return this.save(source, join(dir, 'output.mp4'), {
      mediaType: MediaType.Video,
      variant: MediaVariant.Watermarked,
      folder: StorageFolder.PostVideos,
      extension: 'mp4',
      mimeType: 'video/mp4',
      fileName: watermarkedFileName(source.fileName),
      width: info.width - (info.width % 2),
      height: info.height - (info.height % 2),
      durationSeconds: info.durationSeconds ?? source.durationSeconds,
    });
  }

  /**
   * Clean 360p / 480p / 720p MP4s, smallest first, each saved as soon as it
   * is made; a retry skips the ones already saved.
   */
  private async makeRenditions(
    context: JobContext,
  ): Promise<MediaEntity | undefined> {
    const { source, dir, inputFile, signal } = context;
    const info = await probe(this.ffprobe, join(dir, inputFile), {
      signal,
    }).catch((error: Error) => {
      throw new JobFailure('probe_failed', false, error.message);
    });

    const existing = await this.media.findDerivatives(
      source.id,
      MediaVariant.Rendition,
    );
    const byQuality = new Map(existing.map((item) => [item.quality, item]));
    let largest: MediaEntity | undefined;
    for (const plan of planRenditions(info.width, info.height)) {
      let rendition = byQuality.get(plan.quality);
      if (!rendition) {
        const outputFile = `${plan.quality}p.mp4`;
        await this.encode(
          buildRenditionArgs(plan, inputFile, outputFile),
          dir,
          signal,
          true,
        );
        rendition = await this.save(source, join(dir, outputFile), {
          mediaType: MediaType.Video,
          variant: MediaVariant.Rendition,
          folder: StorageFolder.PostVideos,
          extension: 'mp4',
          mimeType: 'video/mp4',
          fileName: renditionFileName(source.fileName, plan.quality),
          width: plan.width,
          height: plan.height,
          durationSeconds: info.durationSeconds ?? source.durationSeconds,
          quality: plan.quality,
        });
        await rm(join(dir, outputFile), { force: true });
      }
      largest = rendition;
    }
    return largest;
  }

  /** Watermarked JPEG of a photo, upright, at most IMAGE_MAX_SIDE. */
  private async makeImageWatermark(context: JobContext): Promise<MediaEntity> {
    const { job, source, dir, inputFile, signal } = context;
    const stored = await probeImage(this.ffprobe, join(dir, inputFile), {
      signal,
    }).catch((error: Error) => {
      throw new JobFailure('unsupported_image', false, error.message);
    });
    const orientation = readExifOrientation(
      await readFile(join(dir, inputFile)),
    );
    const upright = isSideways(orientation)
      ? { width: stored.height, height: stored.width }
      : stored;
    const size = fitWithin(upright.width, upright.height, IMAGE_MAX_SIDE);

    const drawing = await this.prepareDrawing(job, source, dir, size);
    await this.encode(
      buildImageWatermarkArgs({
        ...drawing,
        inputFile,
        outputFile: 'output.jpg',
        orient: orientationFilters(orientation),
      }),
      dir,
      signal,
      // A photo FFmpeg can't decode won't decode next time either.
      false,
    );
    return this.save(source, join(dir, 'output.jpg'), {
      mediaType: MediaType.Image,
      variant: MediaVariant.Watermarked,
      folder: StorageFolder.PostImages,
      extension: 'jpg',
      mimeType: 'image/jpeg',
      fileName: watermarkedFileName(source.fileName, 'jpg'),
      width: size.width,
      height: size.height,
    });
  }

  /** The same PDF or DOCX with the watermark on every page. */
  private async makeDocumentWatermark(
    context: JobContext,
  ): Promise<MediaEntity> {
    const { job, source, dir, inputFile, signal } = context;
    const kind = DOCUMENT_KINDS[source.mimeType];
    if (!kind) {
      throw new JobFailure('unsupported_document', false, source.mimeType);
    }

    const drawing = await this.prepareDrawing(job, source, dir, {
      width: BADGE_FRAME,
      height: BADGE_FRAME,
    });
    const logo = drawing.logoFile
      ? await probeImage(this.ffprobe, join(dir, drawing.logoFile), { signal })
      : null;
    await this.encode(
      buildBadgeArgs({ ...drawing, logo, outputFile: 'badge.png' }),
      dir,
      signal,
      true,
    );

    const outputFile = `output.${kind}`;
    await stampDocument(
      kind,
      { input: inputFile, badge: 'badge.png', output: outputFile },
      { cwd: dir, timeoutMs: DOCUMENT_TIMEOUT_MS, signal },
    ).catch((error: FfmpegError) => {
      // Password-protected or damaged: the next try would fail too.
      throw new JobFailure(
        error.timedOut ? 'timeout' : 'unsupported_document',
        false,
        `${error.message}\n${error.stderr ?? ''}`.trim(),
      );
    });
    return this.save(source, join(dir, outputFile), {
      mediaType: MediaType.Document,
      variant: MediaVariant.Watermarked,
      folder: StorageFolder.PostDocuments,
      extension: kind,
      mimeType: source.mimeType,
      fileName: watermarkedFileName(source.fileName, kind),
    });
  }

  /**
   * A JPEG preview of a video, at most THUMBNAIL_MAX_SIDE, upright, set as
   * the video's `thumbnailKey`.
   */
  private async makeThumbnail(context: JobContext): Promise<void> {
    const { source, dir, inputFile, signal } = context;
    const info = await probe(this.ffprobe, join(dir, inputFile), {
      signal,
    }).catch((error: Error) => {
      throw new JobFailure('probe_failed', false, error.message);
    });
    const size = fitWithin(info.width, info.height, THUMBNAIL_MAX_SIDE);
    await this.encode(
      buildThumbnailArgs({
        inputFile,
        outputFile: 'thumbnail.jpg',
        ...size,
        seekSeconds: thumbnailSeekSeconds(
          info.durationSeconds ?? source.durationSeconds ?? null,
        ),
      }),
      dir,
      signal,
      true,
    );
    const stored = await this.storageStep(() =>
      readFile(join(dir, 'thumbnail.jpg')).then((bytes) =>
        this.storage.upload(
          bytes,
          generateKey(StorageFolder.Thumbnails, 'jpg'),
          'image/jpeg',
        ),
      ),
    );
    const saved = await this.media
      .setThumbnail(source.id, stored.key)
      .catch(async (error: unknown) => {
        await this.storage.discard(stored.key);
        throw error;
      });
    if (!saved) {
      // Deleted while the job ran.
      await this.storage.discard(stored.key);
    }
  }

  /** Writes the text, logo and font into the job folder. */
  private async prepareDrawing(
    job: VideoProcessingJobEntity,
    source: MediaEntity,
    dir: string,
    size: { width: number; height: number },
  ): Promise<WatermarkDrawing> {
    const handle = job.options?.includeCreatorUsername
      ? await this.handleOf(source.ownerId)
      : null;
    await writeFile(join(dir, 'title.txt'), this.title);
    if (handle) {
      await writeFile(join(dir, 'handle.txt'), handle);
    }
    const logoFile = this.logo ? `logo${extname(this.logo)}` : null;
    if (this.logo && logoFile) {
      await copyFile(this.logo, join(dir, logoFile));
    }
    const fontFile = this.font ? `font${extname(this.font)}` : null;
    if (this.font && fontFile) {
      await copyFile(this.font, join(dir, fontFile));
    }
    return {
      width: size.width,
      height: size.height,
      title: this.title,
      handle,
      titleFile: 'title.txt',
      handleFile: 'handle.txt',
      logoFile,
      fontFile,
    };
  }

  /** Runs FFmpeg; `retryable`: whether a failure (not a timeout) may pass. */
  private async encode(
    args: string[],
    dir: string,
    signal: AbortSignal,
    retryable: boolean,
  ): Promise<void> {
    try {
      await run(this.ffmpeg, args, {
        cwd: dir,
        timeoutMs: this.timeoutMs,
        signal,
      });
    } catch (error) {
      const ffmpegError = error as FfmpegError;
      throw new JobFailure(
        ffmpegError.timedOut ? 'timeout' : 'encode_failed',
        ffmpegError.timedOut || retryable,
        `${ffmpegError.message}\n${ffmpegError.stderr ?? ''}`.trim(),
      );
    }
  }

  /** Stores the file and records it as a generated copy of `source`. */
  private async save(
    source: MediaEntity,
    file: string,
    output: OutputFile,
  ): Promise<MediaEntity> {
    const bytes = await readFile(file);
    const stored = await this.storageStep(() =>
      this.storage.upload(
        bytes,
        generateKey(output.folder, output.extension),
        output.mimeType,
        { downloadName: output.fileName },
      ),
    );
    try {
      return await this.media.create({
        ownerId: source.ownerId,
        mediaType: output.mediaType,
        variant: output.variant,
        sourceMediaId: new Types.ObjectId(source.id),
        status: MediaStatus.Ready,
        fileName: output.fileName,
        mimeType: output.mimeType,
        size: stored.size,
        storageProvider: this.storageDriver,
        storageKey: stored.key,
        checksum: createHash('sha256').update(bytes).digest('hex'),
        width: output.width,
        height: output.height,
        durationSeconds: output.durationSeconds,
        quality: output.quality,
      });
    } catch (error) {
      await this.storage.discard(stored.key);
      throw error;
    }
  }

  /** `@username`, or null before the creator has picked one. */
  private async handleOf(ownerId: string): Promise<string | null> {
    const profile = await this.profiles.findByExternalUserId(ownerId);
    return profile?.username ? `@${profile.username}` : null;
  }

  private async storageStep<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof StorageError) {
        throw new JobFailure('storage_failed', true, error.message);
      }
      throw error;
    }
  }

  /** Requeues jobs a crashed process left in Processing. */
  private async sweep(): Promise<void> {
    try {
      const cutoff = new Date(Date.now() - this.timeoutMs - 5 * 60_000);
      const count = await this.jobs.requeueStale(cutoff);
      if (count > 0) {
        this.logger.warn(
          `Requeued ${count} interrupted processing job(s)`,
          MediaProcessingWorker.name,
        );
      }
    } catch (error) {
      this.logger.error(
        `Processing job sweep failed: ${(error as Error).message}`,
        undefined,
        MediaProcessingWorker.name,
      );
    }
  }

  private resolveFile(name: string, path: string | undefined): string | null {
    if (!path) return null;
    if (existsSync(path)) return path;
    this.logger.warn(
      `${name} "${path}" does not exist; ignoring it`,
      MediaProcessingWorker.name,
    );
    return null;
  }
}

interface JobContext {
  job: VideoProcessingJobEntity;
  source: MediaEntity;
  dir: string;
  inputFile: string;
  signal: AbortSignal;
}

interface OutputFile {
  mediaType: MediaType;
  variant: MediaVariant;
  folder: StorageFolder;
  extension: string;
  mimeType: string;
  fileName: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
  quality?: number;
}
