import {
  MediaStatus,
  MediaType,
  MediaVariant,
  GENERATED_VARIANTS,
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

/** The job that makes each media type's watermarked copy. */
const JOB_TYPE: Partial<Record<MediaType, VideoJobType>> = {
  [MediaType.Video]: VideoJobType.Watermark,
  [MediaType.Image]: VideoJobType.ImageWatermark,
};

/**
 * Queues and reports the watermarked copy of a video or photo ("Download
 * with watermark"). Every ready upload is queued right away; the FFmpeg work
 * happens in MediaProcessingWorker, never in a request.
 */
@Injectable()
export class WatermarkService {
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
   * Queues the watermarked copy of a just-uploaded video or photo. Never
   * throws: a failure here must not fail the upload (the copy can still be
   * requested later through `request`).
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
        WatermarkService.name,
      );
    }
  }

  /** Current state, without queuing anything. */
  async state(media: MediaEntity): Promise<WatermarkResponseDto> {
    const jobType = jobTypeFor(media);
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
    const job = await this.jobs.findLatestForSource(media.id, jobType);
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
   * State, queuing the copy when there is none yet (e.g. uploads from before
   * watermarking existed). Only the owner can retry a failed copy, so
   * viewers can't make the server re-encode a broken file on repeat.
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
      throw new BadRequestException('This file is not ready yet');
    }
    await this.enqueue(media);
    return notReady(WatermarkStatus.Queued);
  }

  private async enqueue(media: MediaEntity): Promise<void> {
    const jobType = jobTypeFor(media);
    const dedupeKey = [media.id, jobType, DEFAULT_WATERMARK_PROFILE].join(':');
    try {
      await this.jobs.create({
        sourceMediaId: new Types.ObjectId(media.id),
        requesterId: media.ownerId,
        jobType,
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
    JOB_TYPE[media.mediaType] !== undefined &&
    !GENERATED_VARIANTS.includes(media.variant) &&
    media.status === MediaStatus.Ready &&
    !media.deletedAt
  );
}

/** The job type for an original video or photo; 400 for anything else. */
function jobTypeFor(media: MediaEntity): VideoJobType {
  const jobType = JOB_TYPE[media.mediaType];
  if (!jobType || GENERATED_VARIANTS.includes(media.variant)) {
    throw new BadRequestException(
      'Only uploaded videos and photos have a watermarked copy',
    );
  }
  return jobType;
}
