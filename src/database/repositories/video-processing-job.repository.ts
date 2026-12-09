import type { VideoProcessingJobEntity } from '@app-types/video-processing-job.types.js';
import {
  VideoJobStatus,
  VideoJobType,
} from '@app-types/video-processing-job.types.js';
import { isValidObjectId } from '@common/utils/object-id.util.js';
import { VideoProcessingJob } from '@database/schemas/video-processing-job.schema.js';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import {
  BaseCrudRepository,
  toPlainEntity,
  type LeanDocument,
} from './base.repository.js';

const ACTIVE = [VideoJobStatus.Queued, VideoJobStatus.Processing];

@Injectable()
export class VideoProcessingJobRepository extends BaseCrudRepository<
  VideoProcessingJob,
  VideoProcessingJobEntity
> {
  constructor(
    @InjectModel(VideoProcessingJob.name) model: Model<VideoProcessingJob>,
  ) {
    super(model);
  }

  /** The queued or running job for an equivalent request, if any. */
  findActiveByDedupeKey(
    dedupeKey: string,
  ): Promise<VideoProcessingJobEntity | null> {
    return this.findOne({ dedupeKey, status: { $in: ACTIVE } });
  }

  /** The most recent job of this type for an original, whatever its state. */
  async findLatestForSource(
    sourceMediaId: string,
    jobType: VideoJobType,
  ): Promise<VideoProcessingJobEntity | null> {
    if (!isValidObjectId(sourceMediaId)) {
      return null;
    }
    const [latest] = await this.findAll(
      { sourceMediaId: new Types.ObjectId(sourceMediaId), jobType },
      { sort: { createdAt: -1 }, limit: 1 },
    );
    return latest ?? null;
  }

  /** Back to the queue after a failed try that may succeed next time. */
  markForRetry(id: string, failureCode: string): Promise<boolean> {
    return this.updateOneWhere(
      { _id: id, status: VideoJobStatus.Processing },
      { $set: { status: VideoJobStatus.Queued, failureCode } },
    );
  }

  /**
   * Requeues jobs stuck in Processing since before `startedBefore`, e.g.
   * after the server restarted mid-encode. Returns how many.
   */
  async requeueStale(startedBefore: Date): Promise<number> {
    const result = await this.model.updateMany(
      {
        status: VideoJobStatus.Processing,
        startedAt: { $lt: startedBefore },
      },
      { $set: { status: VideoJobStatus.Queued, failureCode: 'interrupted' } },
    );
    return result.modifiedCount;
  }

  /**
   * Atomically moves the oldest queued job to Processing for a worker.
   * Two workers can never claim the same job.
   */
  claimNextQueued(): Promise<VideoProcessingJobEntity | null> {
    return this.findOneAndUpdateWhere(
      { status: VideoJobStatus.Queued },
      {
        $set: { status: VideoJobStatus.Processing, startedAt: new Date() },
        $inc: { attempts: 1 },
      },
      { sort: { createdAt: 1 } },
    );
  }

  /** `outputMediaId`: the copy made, or the largest rendition. */
  markCompleted(id: string, outputMediaId?: string): Promise<boolean> {
    return this.updateOneWhere(
      { _id: id, status: VideoJobStatus.Processing },
      {
        $set: {
          status: VideoJobStatus.Completed,
          ...(outputMediaId
            ? { outputMediaId: new Types.ObjectId(outputMediaId) }
            : {}),
          completedAt: new Date(),
        },
      },
    );
  }

  markFailed(id: string, failureCode: string): Promise<boolean> {
    return this.updateOneWhere(
      { _id: id, status: VideoJobStatus.Processing },
      {
        $set: {
          status: VideoJobStatus.Failed,
          failureCode,
          completedAt: new Date(),
        },
      },
    );
  }

  protected toEntity(
    document: LeanDocument<VideoProcessingJob>,
  ): VideoProcessingJobEntity {
    return toPlainEntity(document);
  }
}
