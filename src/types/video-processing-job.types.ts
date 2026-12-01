import type { Entity } from '@database/repositories/base.repository.js';
import type { HydratedDocument } from 'mongoose';
import type { VideoProcessingJob } from '@database/schemas/video-processing-job.schema.js';

export enum VideoJobType {
  Watermark = 'watermark',
}

export enum VideoJobStatus {
  Queued = 'queued',
  Processing = 'processing',
  Completed = 'completed',
  Failed = 'failed',
}

/** What the "Download with watermark" button can show. */
export enum WatermarkStatus {
  /** Download it: `downloadUrl` is set. */
  Ready = 'ready',
  /** Being made; ask again in a few seconds. */
  Queued = 'queued',
  Processing = 'processing',
  /** Could not be made (e.g. a damaged video). */
  Failed = 'failed',
  /** Nobody asked for it yet (videos uploaded before the feature). */
  None = 'none',
  /** Watermarking is switched off on this server. */
  Unavailable = 'unavailable',
}

export type VideoProcessingJobDocument = HydratedDocument<VideoProcessingJob>;

/** What VideoProcessingJobRepository returns: plain object, `id` as a string. */
export type VideoProcessingJobEntity = Entity<VideoProcessingJob>;
