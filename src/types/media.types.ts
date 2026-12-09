import type { Entity } from '@database/repositories/base.repository.js';
import type { HydratedDocument } from 'mongoose';
import type { Media } from '@database/schemas/media.schema.js';

export enum MediaType {
  Image = 'image',
  Video = 'video',
  Document = 'document',
}

export enum MediaStatus {
  Pending = 'pending',
  Uploaded = 'uploaded',
  Processing = 'processing',
  Ready = 'ready',
  Failed = 'failed',
}

/** An original upload, or a file generated from one. */
export enum MediaVariant {
  Original = 'original',
  /** Photo or video with the logo + app name + creator @username. */
  Watermarked = 'watermarked',
  /** A clean, smaller video (360p, 480p, 720p) for slower connections. */
  Rendition = 'rendition',
}

/**
 * Files the server generates from an upload: never attachable to posts,
 * not counted in the quota, deleted with their original. A filter on these
 * (not on Original) also matches uploads from before `variant` existed.
 */
export const GENERATED_VARIANTS: readonly MediaVariant[] = [
  MediaVariant.Watermarked,
  MediaVariant.Rendition,
];

export type MediaDocument = HydratedDocument<Media>;

/** What MediaRepository returns: plain object, `id` as a string. */
export type MediaEntity = Entity<Media>;
