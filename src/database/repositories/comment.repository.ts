import type { CommentEntity } from '@app-types/comment.types.js';
import { Comment, type CommentGif } from '@database/schemas/comment.schema.js';
import { isValidObjectId } from '@common/utils/object-id.util.js';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import {
  BaseCrudRepository,
  toPlainEntity,
  type LeanDocument,
  type RepositoryOptions,
} from './base.repository.js';

@Injectable()
export class CommentRepository extends BaseCrudRepository<
  Comment,
  CommentEntity
> {
  constructor(@InjectModel(Comment.name) model: Model<Comment>) {
    super(model);
  }

  /** A comment or reply that hasn't been soft-deleted. */
  findActiveById(id: string): Promise<CommentEntity | null> {
    if (!isValidObjectId(id)) {
      return Promise.resolve(null);
    }
    return this.findOne({ _id: id, deletedAt: null });
  }

  /** Atomic `repliesCount` change; never drops below zero. */
  incrementReplies(
    id: string,
    by: number,
    options: RepositoryOptions = {},
  ): Promise<boolean> {
    const filter =
      by < 0 ? { _id: id, repliesCount: { $gte: -by } } : { _id: id };
    return this.updateOneWhere(filter, { $inc: { repliesCount: by } }, options);
  }

  /**
   * Atomic `likesCount` change; never drops below zero. Resolves to the new
   * count (the stored one if it was already zero).
   */
  async adjustLikes(id: string, by: number): Promise<number> {
    const filter =
      by < 0 ? { _id: id, likesCount: { $gte: -by } } : { _id: id };
    const comment = await this.findOneAndUpdateWhere(filter, {
      $inc: { likesCount: by },
    });
    if (comment) return comment.likesCount;
    return (await this.findById(id))?.likesCount ?? 0;
  }

  /**
   * Author-only edit of an active comment or reply: its text, its GIF, or
   * both. `gif: null` removes the GIF; an omitted field is kept.
   */
  updateContent(
    id: string,
    authorId: string,
    changes: { body?: string; gif?: CommentGif | null },
  ): Promise<CommentEntity | null> {
    const set: Record<string, unknown> = { editedAt: new Date() };
    if (changes.body !== undefined) set.body = changes.body;
    if (changes.gif !== undefined) set.gif = changes.gif;
    return this.findOneAndUpdateWhere(
      { _id: id, authorId, deletedAt: null },
      { $set: set },
    );
  }

  /** An active comment or reply shows this uploaded GIF. */
  async isMediaUsed(mediaId: string): Promise<boolean> {
    if (!isValidObjectId(mediaId)) return false;
    return (
      (await this.model.exists({
        'gif.mediaId': new Types.ObjectId(mediaId),
        deletedAt: null,
      })) !== null
    );
  }

  /**
   * Resolves to true when an active comment was soft-deleted. Conditional,
   * so deleting twice never moves counters twice.
   */
  softDelete(id: string, authorId: string): Promise<boolean> {
    if (!isValidObjectId(id)) {
      return Promise.resolve(false);
    }
    return this.updateOneWhere(
      { _id: id, authorId, deletedAt: null },
      { $set: { deletedAt: new Date() } },
    );
  }

  /**
   * Posts the user commented on or replied to since `since`, newest first,
   * once per comment (feed affinity).
   */
  async findRecentPostIdsBy(
    authorId: string,
    since: Date,
    limit: number,
  ): Promise<string[]> {
    const comments = await this.findProjected<Pick<Comment, 'postId'>>(
      { authorId, createdAt: { $gte: since }, deletedAt: null },
      { postId: 1 },
      { sort: { createdAt: -1 }, limit },
    );
    return comments.map((comment) => comment.postId.toString());
  }

  protected toEntity(document: LeanDocument<Comment>): CommentEntity {
    return toPlainEntity(document);
  }
}
