import type { CommentLikeEntity } from '@app-types/comment-like.types.js';
import { isValidObjectId } from '@common/utils/object-id.util.js';
import { CommentLike } from '@database/schemas/comment-like.schema.js';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import {
  BaseCrudRepository,
  toPlainEntity,
  type LeanDocument,
} from './base.repository.js';

@Injectable()
export class CommentLikeRepository extends BaseCrudRepository<
  CommentLike,
  CommentLikeEntity
> {
  constructor(@InjectModel(CommentLike.name) model: Model<CommentLike>) {
    super(model);
  }

  /** Resolves to true when a like was removed. */
  deletePair(commentId: string, userId: string): Promise<boolean> {
    if (!isValidObjectId(commentId)) {
      return Promise.resolve(false);
    }
    return this.deleteOne({
      commentId: new Types.ObjectId(commentId),
      userId,
    });
  }

  /** Which of `commentIds` the user has liked (for `isLiked` on a page). */
  async findLikedIds(userId: string, commentIds: string[]): Promise<string[]> {
    const ids = commentIds
      .filter(isValidObjectId)
      .map((id) => new Types.ObjectId(id));
    if (ids.length === 0) {
      return [];
    }
    const likes = await this.findProjected<Pick<CommentLike, 'commentId'>>(
      { userId, commentId: { $in: ids } },
      { commentId: 1 },
    );
    return likes.map((like) => like.commentId.toString());
  }

  protected toEntity(document: LeanDocument<CommentLike>): CommentLikeEntity {
    return toPlainEntity(document);
  }
}
