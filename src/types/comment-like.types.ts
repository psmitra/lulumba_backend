import type { Entity } from '@database/repositories/base.repository.js';
import type { CommentLike } from '@database/schemas/comment-like.schema.js';

/** What CommentLikeRepository returns: plain object, `id` as a string. */
export type CommentLikeEntity = Entity<CommentLike>;
