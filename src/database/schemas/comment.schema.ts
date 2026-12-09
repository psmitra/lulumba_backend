import { GifSource } from '@app-types/comment.types.js';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { SchemaTypes } from 'mongoose';
import type { Types } from 'mongoose';

/**
 * The GIF on a comment or reply, resolved by the server when it was posted:
 * never URLs a client sent.
 */
@Schema({ _id: false })
export class CommentGif {
  @Prop({ type: String, enum: Object.values(GifSource), required: true })
  source: GifSource;

  // GIPHY: its id, and the URLs and title GIPHY gave for it.
  @Prop({ type: String })
  giphyId?: string;

  @Prop({ type: String })
  url?: string;

  @Prop({ type: String })
  mp4Url?: string;

  @Prop({ type: String })
  stillUrl?: string;

  @Prop({ type: String })
  title?: string;

  // Upload: the author's own .gif; media can't be deleted while in use.
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Media' })
  mediaId?: Types.ObjectId;

  @Prop({ type: String })
  storageKey?: string;

  @Prop({ type: Number })
  width?: number;

  @Prop({ type: Number })
  height?: number;
}

export const CommentGifSchema = SchemaFactory.createForClass(CommentGif);

/**
 * Comments and replies share this collection. A top-level comment has
 * `parentId: null`; a reply points at its comment. Replies are one level deep:
 * the service rejects a reply whose parent is itself a reply.
 */
@Schema({ collection: 'comments', timestamps: true })
export class Comment {
  @Prop({
    type: SchemaTypes.ObjectId,
    ref: 'Post',
    required: true,
    immutable: true,
  })
  postId: Types.ObjectId;

  @Prop({
    type: SchemaTypes.ObjectId,
    ref: 'Comment',
    default: null,
    immutable: true,
  })
  parentId: Types.ObjectId | null;

  // External auth system's user id.
  @Prop({ type: String, required: true, immutable: true, trim: true })
  authorId: string;

  // Empty when the comment is only a GIF; the service needs text or a GIF.
  @Prop({ type: String, default: '', trim: true, maxlength: 2000 })
  body: string;

  @Prop({ type: CommentGifSchema, default: null })
  gif: CommentGif | null;

  // Top-level comments only; server-maintained (atomic $inc).
  @Prop({ type: Number, default: 0, min: 0 })
  repliesCount: number;

  // Likes on this comment or reply; server-maintained (atomic $inc).
  @Prop({ type: Number, default: 0, min: 0 })
  likesCount: number;

  // Set when the author edits the body (updatedAt also moves on counters).
  @Prop({ type: Date })
  editedAt?: Date;

  // Soft delete; a deleted comment with replies can be shown as "[deleted]".
  @Prop({ type: Date })
  deletedAt?: Date;

  // Maintained by `timestamps: true`; declared for typing only.
  createdAt: Date;
  updatedAt: Date;
}

export const CommentSchema = SchemaFactory.createForClass(Comment);

// A post's top-level comments (parentId: null), oldest or newest first.
CommentSchema.index({ postId: 1, parentId: 1, createdAt: 1, _id: 1 });
// Replies to a comment, chronological.
CommentSchema.index({ parentId: 1, createdAt: 1, _id: 1 });
// A user's recent comments (feed affinity).
CommentSchema.index({ authorId: 1, createdAt: -1 });
// Comments showing an uploaded GIF, so the GIF can't be deleted under them.
CommentSchema.index(
  { 'gif.mediaId': 1 },
  { partialFilterExpression: { 'gif.mediaId': { $exists: true } } },
);
