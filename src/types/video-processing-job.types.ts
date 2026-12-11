import type { Entity } from '@database/repositories/base.repository.js';
import type { HydratedDocument } from 'mongoose';
import type { VideoProcessingJob } from '@database/schemas/video-processing-job.schema.js';

/**
 * What a processing job makes from an upload. The collection is still named
 * after videos, but photos and documents use the same worker and queue.
 */
export enum VideoJobType {
  /** Full-size watermarked copy of a video ("Download with watermark"). */
  Watermark = 'watermark',
  /** Clean 360p / 480p / 720p copies of a video, up to its own size. */
  Renditions = 'renditions',
  /** Watermarked JPEG copy of a photo, at most 1080px on its long side. */
  ImageWatermark = 'image_watermark',
  /** Copy of a PDF or Word document with the watermark on every page. */
  DocumentWatermark = 'document_watermark',
  /**
   * JPEG preview of a video (at most 720px), set as the video's own
   * `thumbnailKey` rather than a separate media record.
   */
  Thumbnail = 'thumbnail',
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
  /** Could not be made (e.g. a damaged video, a locked PDF). */
  Failed = 'failed',
  /** Nobody asked for it yet (uploads from before the feature). */
  None = 'none',
  /** Watermarking is switched off on this server. */
  Unavailable = 'unavailable',
}

export type VideoProcessingJobDocument = HydratedDocument<VideoProcessingJob>;

/** What VideoProcessingJobRepository returns: plain object, `id` as a string. */
export type VideoProcessingJobEntity = Entity<VideoProcessingJob>;
