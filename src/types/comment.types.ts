import type { Entity } from '@database/repositories/base.repository.js';
import type { HydratedDocument } from 'mongoose';
import type { Comment } from '@database/schemas/comment.schema.js';

export type CommentDocument = HydratedDocument<Comment>;

/** What CommentRepository returns: plain object, `id` as a string. */
export type CommentEntity = Entity<Comment>;

/** Where a comment's GIF comes from. */
export enum GifSource {
  /** Picked from GIPHY search; its URLs point at GIPHY's CDN. */
  Giphy = 'giphy',
  /** A .gif the author uploaded through POST /media/uploads. */
  Upload = 'upload',
}
