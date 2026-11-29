import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes } from 'mongoose';
import type { Types } from 'mongoose';

/**
 * A like on a comment or a reply (both live in `comments`). Kept apart from
 * post likes, which feed ranking and affinity read.
 */
@Schema({
  collection: 'comment_likes',
  timestamps: { createdAt: true, updatedAt: false },
})
export class CommentLike {
  @Prop({
    type: SchemaTypes.ObjectId,
    ref: 'Comment',
    required: true,
    immutable: true,
  })
  commentId: Types.ObjectId;

  // External auth system's user id.
  @Prop({ type: String, required: true, immutable: true, trim: true })
  userId: string;

  // Maintained by `timestamps`; declared for typing only.
  createdAt: Date;
}

export const CommentLikeSchema = SchemaFactory.createForClass(CommentLike);

// One like per user per comment; also serves "is liked" checks.
CommentLikeSchema.index({ commentId: 1, userId: 1 }, { unique: true });
// "Which of these comments did I like" for a page of comments.
CommentLikeSchema.index({ userId: 1, commentId: 1 });
