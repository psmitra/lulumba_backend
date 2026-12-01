import {
  MediaStatus,
  MediaType,
  MediaVariant,
  type MediaEntity,
} from '@app-types/media.types.js';
import type { VideoProcessingJobEntity } from '@app-types/video-processing-job.types.js';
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
import { FfmpegError, isAvailable, probe, run } from './ffmpeg.js';
import { buildWatermarkArgs, watermarkedFileName } from './watermark-filter.js';

// How often to look for queued jobs when idle.
const POLL_MS = 3_000;
// How often to requeue jobs left in Processing by a crashed process.
const SWEEP_MS = 5 * 60_000;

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

const INPUT_EXTENSION: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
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
 * Makes the watermarked copy of each uploaded video, one job at a time per
 * WATERMARK_CONCURRENCY slot. Jobs live in MongoDB (`video_processing_jobs`),
 * so they survive restarts, and claiming is atomic, so several API
 * instances can each run a worker without doing the same job twice.
 *
 * The original is never changed: the copy is a new `media` record
 * (variant `watermarked`, `sourceMediaId` = the original).
 */
@Injectable()
export class VideoWatermarkWorker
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
      config.get('WATERMARK_ENABLED', { infer: true }) &&
      config.get('WATERMARK_WORKER_ENABLED', { infer: true });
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
        `Video watermark worker not started: ${hasFfmpeg ? '' : `"${this.ffmpeg}" `}` +
          `${hasFfprobe ? '' : `"${this.ffprobe}" `}not found. Install FFmpeg ` +
          'or set FFMPEG_PATH / FFPROBE_PATH. Uploads keep working; their ' +
          'watermark jobs wait in the queue until a worker runs.',
        VideoWatermarkWorker.name,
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
      `Video watermark worker started (${this.concurrency} at a time)`,
      VideoWatermarkWorker.name,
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
        `Could not claim a watermark job: ${(error as Error).message}`,
        undefined,
        VideoWatermarkWorker.name,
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
    try {
      const copy = await this.makeCopy(job, signal);
      await this.jobs.markCompleted(job.id, copy.id);
      this.logger.log(
        `Watermarked media ${job.sourceMediaId.toString()} in ` +
          `${Math.round((Date.now() - started) / 1000)}s`,
        VideoWatermarkWorker.name,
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
        `Watermark job ${job.id} (media ${job.sourceMediaId.toString()}, ` +
          `try ${job.attempts}/${this.maxAttempts}) failed: ` +
          `${failure.code}: ${failure.message}` +
          (retry ? '; will retry' : ''),
        undefined,
        VideoWatermarkWorker.name,
      );
      await (
        retry
          ? this.jobs.markForRetry(job.id, failure.code)
          : this.jobs.markFailed(job.id, failure.code)
      ).catch(() => false);
    }
  }

  private async makeCopy(
    job: VideoProcessingJobEntity,
    signal: AbortSignal,
  ): Promise<MediaEntity> {
    if (job.attempts > this.maxAttempts) {
      throw new JobFailure(
        job.failureCode ?? 'too_many_attempts',
        false,
        'Gave up after the maximum number of tries',
      );
    }
    const sourceId = job.sourceMediaId.toString();
    const source = await this.media.findActiveById(sourceId);
    if (
      !source ||
      source.status !== MediaStatus.Ready ||
      source.mediaType !== MediaType.Video
    ) {
      throw new JobFailure('source_missing', false, 'The video is gone');
    }
    // A copy from an earlier try that was saved but not marked completed.
    const existing = await this.media.findDerivative(
      sourceId,
      MediaVariant.Watermarked,
    );
    if (existing) {
      return existing;
    }

    const dir = await mkdtemp(join(tmpdir(), 'lulumba-watermark-'));
    try {
      return await this.encode(job, source, dir, signal);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async encode(
    job: VideoProcessingJobEntity,
    source: MediaEntity,
    dir: string,
    signal: AbortSignal,
  ): Promise<MediaEntity> {
    const inputFile = `input.${INPUT_EXTENSION[source.mimeType] ?? 'mp4'}`;
    await this.storageStep(() =>
      this.storage.downloadTo(source.storageKey, join(dir, inputFile)),
    );

    const info = await probe(this.ffprobe, join(dir, inputFile), {
      signal,
    }).catch((error: Error) => {
      throw new JobFailure('probe_failed', false, error.message);
    });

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

    const outputFile = 'output.mp4';
    try {
      await run(
        this.ffmpeg,
        buildWatermarkArgs({
          width: info.width,
          height: info.height,
          title: this.title,
          handle,
          inputFile,
          outputFile,
          titleFile: 'title.txt',
          handleFile: 'handle.txt',
          logoFile,
          fontFile,
        }),
        { cwd: dir, timeoutMs: this.timeoutMs, signal },
      );
    } catch (error) {
      const ffmpegError = error as FfmpegError;
      throw new JobFailure(
        ffmpegError.timedOut ? 'timeout' : 'encode_failed',
        true,
        `${ffmpegError.message}\n${ffmpegError.stderr ?? ''}`.trim(),
      );
    }

    const output = await readFile(join(dir, outputFile));
    const fileName = watermarkedFileName(source.fileName);
    const stored = await this.storageStep(() =>
      this.storage.upload(
        output,
        generateKey(StorageFolder.PostVideos, 'mp4'),
        'video/mp4',
        { downloadName: fileName },
      ),
    );
    try {
      return await this.media.create({
        ownerId: source.ownerId,
        mediaType: MediaType.Video,
        variant: MediaVariant.Watermarked,
        sourceMediaId: new Types.ObjectId(source.id),
        status: MediaStatus.Ready,
        fileName,
        mimeType: 'video/mp4',
        size: stored.size,
        storageProvider: this.storageDriver,
        storageKey: stored.key,
        checksum: createHash('sha256').update(output).digest('hex'),
        width: info.width - (info.width % 2),
        height: info.height - (info.height % 2),
        durationSeconds: info.durationSeconds ?? source.durationSeconds,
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
          `Requeued ${count} interrupted watermark job(s)`,
          VideoWatermarkWorker.name,
        );
      }
    } catch (error) {
      this.logger.error(
        `Watermark job sweep failed: ${(error as Error).message}`,
        undefined,
        VideoWatermarkWorker.name,
      );
    }
  }

  private resolveFile(name: string, path: string | undefined): string | null {
    if (!path) return null;
    if (existsSync(path)) return path;
    this.logger.warn(
      `${name} "${path}" does not exist; ignoring it`,
      VideoWatermarkWorker.name,
    );
    return null;
  }
}
