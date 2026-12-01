import {
  MediaStatus,
  MediaType,
  MediaVariant,
  type MediaEntity,
} from '@app-types/media.types.js';
import {
  VideoJobStatus,
  VideoJobType,
  WatermarkStatus,
} from '@app-types/video-processing-job.types.js';
import type { EnvironmentVariables } from '@common/config/env.validation.js';
import { DuplicateKeyError } from '@common/exceptions/duplicate-key.error.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { StorageService } from '@common/services/storage.service.js';
import { MediaRepository } from '@database/repositories/media.repository.js';
import { VideoProcessingJobRepository } from '@database/repositories/video-processing-job.repository.js';
import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import type { WatermarkResponseDto } from '../dto/media-response.dto.js';

/** The only watermark look for now; part of the dedupe key for later ones. */
export const DEFAULT_WATERMARK_PROFILE = 'default';

/**
 * Queues and reports the watermarked copy of a video ("Download with
 * watermark"). Every ready video upload is queued right away; the FFmpeg
 * work happens in VideoWatermarkWorker, never in a request.
 */
@Injectable()
export class VideoWatermarkService {
  readonly enabled: boolean;

  constructor(
    private readonly media: MediaRepository,
    private readonly jobs: VideoProcessingJobRepository,
    private readonly storage: StorageService,
    private readonly logger: AppLogger,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.enabled = config.get('WATERMARK_ENABLED', { infer: true });
  }

  /**
   * Queues the watermarked copy of a just-uploaded video. Never throws: a
   * failure here must not fail the upload (the copy can still be requested
   * later through `request`).
   */
  async enqueueAfterUpload(media: MediaEntity): Promise<void> {
    if (!this.enabled || !isWatermarkable(media)) {
      return;
    }
    try {
      await this.enqueue(media);
    } catch (error) {
      this.logger.error(
        `Could not queue watermark for media ${media.id}: ${(error as Error).message}`,
        undefined,
        VideoWatermarkService.name,
      );
    }
  }

  /** Current state, without queuing anything. */
  async state(media: MediaEntity): Promise<WatermarkResponseDto> {
    assertVideo(media);
    const copy = await this.media.findDerivative(
      media.id,
      MediaVariant.Watermarked,
    );
    if (copy?.status === MediaStatus.Ready) {
      return this.ready(copy);
    }
    if (!this.enabled) {
      return notReady(WatermarkStatus.Unavailable);
    }
    const job = await this.jobs.findLatestForSource(
      media.id,
      VideoJobType.Watermark,
    );
    switch (job?.status) {
      case VideoJobStatus.Queued:
        return notReady(WatermarkStatus.Queued);
      case VideoJobStatus.Processing:
        return notReady(WatermarkStatus.Processing);
      case VideoJobStatus.Failed:
        return notReady(WatermarkStatus.Failed);
      default:
        // No job, or completed but the copy has since been removed.
        return notReady(WatermarkStatus.None);
    }
  }

  /**
   * State, queuing the copy when there is none yet (e.g. videos uploaded
   * before watermarking existed). Only the owner can retry a failed copy,
   * so viewers can't make the server re-encode a broken video on repeat.
   */
  async request(
    media: MediaEntity,
    callerId: string,
  ): Promise<WatermarkResponseDto> {
    const current = await this.state(media);
    const retry =
      current.status === WatermarkStatus.Failed && media.ownerId === callerId;
    if (current.status !== WatermarkStatus.None && !retry) {
      return current;
    }
    if (!isWatermarkable(media)) {
      throw new BadRequestException('This video is not ready yet');
    }
    await this.enqueue(media);
    return notReady(WatermarkStatus.Queued);
  }

  private async enqueue(media: MediaEntity): Promise<void> {
    const dedupeKey = [
      media.id,
      VideoJobType.Watermark,
      DEFAULT_WATERMARK_PROFILE,
    ].join(':');
    try {
      await this.jobs.create({
        sourceMediaId: new Types.ObjectId(media.id),
        requesterId: media.ownerId,
        jobType: VideoJobType.Watermark,
        options: {
          watermarkProfile: DEFAULT_WATERMARK_PROFILE,
          includeCreatorUsername: true,
        },
        dedupeKey,
      });
    } catch (error) {
      // An equivalent job is already queued or running: nothing to do.
      if (!(error instanceof DuplicateKeyError)) {
        throw error;
      }
    }
  }

  private ready(copy: MediaEntity): WatermarkResponseDto {
    return {
      status: WatermarkStatus.Ready,
      downloadUrl: this.storage.getUrl(copy.storageKey),
      fileName: copy.fileName,
      size: copy.size,
    };
  }
}

function notReady(status: WatermarkStatus): WatermarkResponseDto {
  return { status, downloadUrl: null, fileName: null, size: null };
}

function isWatermarkable(media: MediaEntity): boolean {
  return (
    media.mediaType === MediaType.Video &&
    media.variant !== MediaVariant.Watermarked &&
    media.status === MediaStatus.Ready &&
    !media.deletedAt
  );
}

function assertVideo(media: MediaEntity): void {
  if (
    media.mediaType !== MediaType.Video ||
    media.variant === MediaVariant.Watermarked
  ) {
    throw new BadRequestException('Only uploaded videos have a watermark copy');
  }
}
