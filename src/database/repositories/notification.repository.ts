import type { NotificationEntity } from '@app-types/notification.types.js';
import { Notification } from '@database/schemas/notification.schema.js';
import { isValidObjectId } from '@common/utils/object-id.util.js';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import {
  BaseCrudRepository,
  toPlainEntity,
  type LeanDocument,
} from './base.repository.js';

@Injectable()
export class NotificationRepository extends BaseCrudRepository<
  Notification,
  NotificationEntity
> {
  constructor(@InjectModel(Notification.name) model: Model<Notification>) {
    super(model);
  }

  countUnread(recipientId: string): Promise<number> {
    return this.count({ recipientId, isRead: false });
  }

  /** Resolves to true when the recipient's notification was found. */
  markRead(id: string, recipientId: string): Promise<boolean> {
    if (!isValidObjectId(id)) {
      return Promise.resolve(false);
    }
    return this.updateOneWhere(
      { _id: id, recipientId },
      { $set: { isRead: true, readAt: new Date() } },
    );
  }

  /** Resolves to the number of notifications marked as read. */
  async markAllRead(recipientId: string): Promise<number> {
    const result = await this.model.updateMany(
      { recipientId, isRead: false },
      { $set: { isRead: true, readAt: new Date() } },
    );
    return result.modifiedCount;
  }

  /**
   * Marks the recipient's own notifications among `ids` as read; others'
   * ids are ignored. Resolves to the number newly marked.
   */
  async markManyRead(recipientId: string, ids: string[]): Promise<number> {
    const valid = ids
      .filter(isValidObjectId)
      .map((id) => new Types.ObjectId(id));
    if (valid.length === 0) {
      return 0;
    }
    const result = await this.model.updateMany(
      { _id: { $in: valid }, recipientId, isRead: false },
      { $set: { isRead: true, readAt: new Date() } },
    );
    return result.modifiedCount;
  }

  /** Every notification about a post (it was deleted). */
  async deleteForPost(postId: string): Promise<void> {
    if (!isValidObjectId(postId)) return;
    await this.model.deleteMany({ postId: new Types.ObjectId(postId) });
  }

  /**
   * Notifications about one comment itself (comment, like, mention on it),
   * not about its replies, which survive under a "[deleted]" marker.
   */
  async deleteForComment(commentId: string): Promise<void> {
    if (!isValidObjectId(commentId)) return;
    await this.model.deleteMany({
      commentId: new Types.ObjectId(commentId),
      replyId: { $exists: false },
    });
  }

  /** Notifications about one reply (reply, like, mention on it). */
  async deleteForReply(replyId: string): Promise<void> {
    if (!isValidObjectId(replyId)) return;
    await this.model.deleteMany({ replyId: new Types.ObjectId(replyId) });
  }

  protected toEntity(document: LeanDocument<Notification>): NotificationEntity {
    return toPlainEntity(document);
  }
}
