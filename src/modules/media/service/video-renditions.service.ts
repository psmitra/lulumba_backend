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
 * Clean 360p / 480p / 720p copies of each uploaded video (up to its own
 * size), so the app can play a smaller one on a slow connection. Queued on
 * upload; MediaProcessingWorker makes them.
 */
@Injectable()
export class VideoRenditionsService {
  readonly enabled: boolean;

  constructor(
    private readonly media: MediaRepository,
    private readonly jobs: VideoProcessingJobRepository,
    private readonly storage: StorageService,
    private readonly logger: AppLogger,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.enabled = config.get('VIDEO_RENDITIONS_ENABLED', { infer: true });
  }

  /** Queues the renditions of a just-uploaded video. Never throws. */
  async enqueueAfterUpload(media: MediaEntity): Promise<void> {
    if (
      !this.enabled ||
      media.mediaType !== MediaType.Video ||
      GENERATED_VARIANTS.includes(media.variant) ||
      media.status !== MediaStatus.Ready ||
      media.deletedAt
    ) {
      return;
    }
    try {
      await this.jobs.create({
        sourceMediaId: new Types.ObjectId(media.id),
        requesterId: media.ownerId,
        jobType: VideoJobType.Renditions,
        dedupeKey: [media.id, VideoJobType.Renditions].join(':'),
      });
    } catch (error) {
      // Already queued or running: nothing to do.
      if (error instanceof DuplicateKeyError) {
        return;
      }
      this.logger.error(
        `Could not queue renditions for media ${media.id}: ${(error as Error).message}`,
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
