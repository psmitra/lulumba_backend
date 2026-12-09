import {
  GENERATED_VARIANTS,
  MediaStatus,
  MediaType,
  MediaVariant,
  type MediaEntity,
} from '@app-types/media.types.js';
import { VideoJobType } from '@app-types/video-processing-job.types.js';
import type { EnvironmentVariables } from '@common/config/env.validation.js';
import { DuplicateKeyError } from '@common/exceptions/duplicate-key.error.js';
import { AppLogger } from '@common/logger/logger.service.js';
import { StorageService } from '@common/services/storage.service.js';
import { MediaRepository } from '@database/repositories/media.repository.js';
import { VideoProcessingJobRepository } from '@database/repositories/video-processing-job.repository.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import { VideoQualityDto } from '../dto/media-response.dto.js';

/**
 * The playback files of each uploaded video: a JPEG thumbnail to show
 * before it loads, and clean 360p / 480p / 720p copies (up to its own size)
 * to play a smaller one on a slow connection. Queued on upload, thumbnail
 * first so it is ready soonest; MediaProcessingWorker makes them.
 */
@Injectable()
export class VideoRenditionsService {
  readonly enabled: boolean;
  private readonly thumbnails: boolean;

  constructor(
    private readonly media: MediaRepository,
    private readonly jobs: VideoProcessingJobRepository,
    private readonly storage: StorageService,
    private readonly logger: AppLogger,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.enabled = config.get('VIDEO_RENDITIONS_ENABLED', { infer: true });
    this.thumbnails = config.get('VIDEO_THUMBNAILS_ENABLED', { infer: true });
  }

  /** Queues the thumbnail and renditions of a new video. Never throws. */
  async enqueueAfterUpload(media: MediaEntity): Promise<void> {
    if (
      media.mediaType !== MediaType.Video ||
      GENERATED_VARIANTS.includes(media.variant) ||
      media.status !== MediaStatus.Ready ||
      media.deletedAt
    ) {
      return;
    }
    // Oldest jobs run first: the quick thumbnail before the encodes.
    if (this.thumbnails && !media.thumbnailKey) {
      await this.enqueue(media, VideoJobType.Thumbnail);
    }
    if (this.enabled) {
      await this.enqueue(media, VideoJobType.Renditions);
    }
  }

  private async enqueue(
    media: MediaEntity,
    jobType: VideoJobType,
  ): Promise<void> {
    try {
      await this.jobs.create({
        sourceMediaId: new Types.ObjectId(media.id),
        requesterId: media.ownerId,
        jobType,
        dedupeKey: [media.id, jobType].join(':'),
      });
    } catch (error) {
      // Already queued or running: nothing to do.
      if (error instanceof DuplicateKeyError) {
        return;
      }
      this.logger.error(
        `Could not queue the ${jobType} job for media ${media.id}: ${(error as Error).message}`,
        undefined,
        VideoRenditionsService.name,
      );
    }
  }

  /** The ready renditions of one video, smallest first. */
  async qualitiesOf(media: MediaEntity): Promise<VideoQualityDto[]> {
    if (
      media.mediaType !== MediaType.Video ||
      media.status !== MediaStatus.Ready
    ) {
      return [];
    }
    const renditions = await this.media.findReadyDerivativesOf(
      [media.id],
      MediaVariant.Rendition,
    );
    return VideoQualityDto.listFrom(renditions, (key) =>
      this.storage.getUrl(key),
    );
  }
}
