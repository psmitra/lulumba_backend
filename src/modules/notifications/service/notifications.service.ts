import type { CommentEntity } from '@app-types/comment.types.js';
import {
  NotificationType,
  type NotificationEntity,
} from '@app-types/notification.types.js';
import type { PostEntity } from '@app-types/post.types.js';
import { DuplicateKeyError } from '@common/exceptions/duplicate-key.error.js';
import { AppLogger } from '@common/logger/logger.service.js';
import type { CursorMeta } from '@common/response/response.interface.js';
import { cursorMeta, parseCursorQuery } from '@common/utils/cursor.util.js';
import { BlockRepository } from '@database/repositories/block.repository.js';
import { NotificationRepository } from '@database/repositories/notification.repository.js';
import { ProfileRepository } from '@database/repositories/profile.repository.js';
import type { Notification } from '@database/schemas/notification.schema.js';
import { ProfileSummaryDto } from '@modules/profiles/dto/profile-summary.dto.js';
import { Injectable } from '@nestjs/common';
import { Types, type QueryFilter } from 'mongoose';
import type {
  ListNotificationsQueryDto,
  NotificationResponseDto,
} from '../dto/notification.dto.js';

/** At most this many users are notified per @mention list. */
export const MAX_MENTIONS = 20;
const TEXT_LENGTH = 140;

interface NotifyInput {
  recipientId: string;
  actorId: string;
  type: NotificationType;
  postId?: string;
  commentId?: string;
  replyId?: string;
  text?: string;
  /** Notify at most once for this subject, e.g. a post id for its likes. */
  onceFor?: string;
}

/** Where a mention was written. */
export interface MentionTarget {
  postId: string;
  commentId?: string;
  replyId?: string;
  text?: string;
}

/**
 * In-app notifications. The event methods are called by the modules where
 * things happen (follow, likes, comments, posts). They never throw: a
 * notification that fails is logged, and the action itself still succeeds.
 * Nobody is notified about their own actions, or by someone they block (or
 * who blocks them).
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly notifications: NotificationRepository,
    private readonly profiles: ProfileRepository,
    private readonly blocks: BlockRepository,
    private readonly logger: AppLogger,
  ) {}

  // ---- Events ------------------------------------------------------------

  followed(actorId: string, userId: string): Promise<void> {
    return this.notify({
      recipientId: userId,
      actorId,
      type: NotificationType.NewFollower,
      onceFor: userId,
    });
  }

  postLiked(actorId: string, post: PostEntity): Promise<void> {
    return this.notify({
      recipientId: post.authorId,
      actorId,
      type: NotificationType.PostLike,
      postId: post.id,
      text: post.caption,
      onceFor: post.id,
    });
  }

  commented(
    actorId: string,
    post: PostEntity,
    comment: CommentEntity,
  ): Promise<void> {
    return this.notify({
      recipientId: post.authorId,
      actorId,
      type: NotificationType.PostComment,
      postId: post.id,
      commentId: comment.id,
      text: commentText(comment),
    });
  }

  replied(
    actorId: string,
    parent: CommentEntity,
    reply: CommentEntity,
  ): Promise<void> {
    return this.notify({
      recipientId: parent.authorId,
      actorId,
      type: NotificationType.CommentReply,
      postId: parent.postId.toString(),
      commentId: parent.id,
      replyId: reply.id,
      text: commentText(reply),
    });
  }

  /** A like on a comment or on a reply. */
  commentLiked(actorId: string, item: CommentEntity): Promise<void> {
    const isReply = item.parentId !== null;
    return this.notify({
      recipientId: item.authorId,
      actorId,
      type: NotificationType.CommentLike,
      postId: item.postId.toString(),
      commentId: isReply ? item.parentId!.toString() : item.id,
      replyId: isReply ? item.id : undefined,
      text: commentText(item),
      onceFor: item.id,
    });
  }

  /**
   * @mentions in a new post, comment or reply. `userIds` come from the
   * client; unknown or disabled users, people who can't see the post
   * (`canSee`) and those in `except` (already notified for this action)
   * are skipped. Each user is notified once per post, comment or reply.
   */
  async mentioned(
    actorId: string,
    userIds: string[] | undefined,
    target: MentionTarget,
    canSee: (userId: string) => Promise<boolean>,
    except: string[] = [],
  ): Promise<void> {
    try {
      const skip = new Set([actorId, ...except]);
      const candidates = [...new Set(userIds ?? [])]
        .filter((id) => !skip.has(id))
        .slice(0, MAX_MENTIONS);
      if (candidates.length === 0) return;

      const profiles = await this.profiles.findByExternalUserIds(candidates);
      const active = profiles
        .filter((profile) => profile.isActive)
        .map((profile) => profile.externalUserId);
      for (const userId of active) {
        if (!(await canSee(userId))) continue;
        await this.notify({
          recipientId: userId,
          actorId,
          type: NotificationType.Mention,
          ...target,
          onceFor: target.replyId ?? target.commentId ?? target.postId,
        });
      }
    } catch (error) {
      this.warn('mention', error);
    }
  }

  // ---- Cleanup when content is deleted -----------------------------------

  removeForPost(postId: string): Promise<void> {
    return this.quietly('cleanup', () =>
      this.notifications.deleteForPost(postId),
    );
  }

  removeForComment(commentId: string): Promise<void> {
    return this.quietly('cleanup', () =>
      this.notifications.deleteForComment(commentId),
    );
  }

  removeForReply(replyId: string): Promise<void> {
    return this.quietly('cleanup', () =>
      this.notifications.deleteForReply(replyId),
    );
  }

  // ---- The recipient's list ----------------------------------------------

  /**
   * Newest first. Notifications from disabled profiles or from users blocked
   * either way are left out (the cursor still comes from the raw page).
   */
  async list(
    recipientId: string,
    query: ListNotificationsQueryDto,
  ): Promise<{ items: NotificationResponseDto[]; meta: CursorMeta }> {
    const after = parseCursorQuery(query.cursor);
    const filter: QueryFilter<Notification> = { recipientId };
    if (query.unread) {
      filter.isRead = false;
    }
    const page = await this.notifications.findCursorPage(
      filter,
      query.limit,
      after,
    );
    return {
      items: await this.present(recipientId, page.items),
      meta: cursorMeta(page, query.limit),
    };
  }

  unreadCount(recipientId: string): Promise<number> {
    return this.notifications.countUnread(recipientId);
  }

  /** `ids` omitted: everything. Others' ids are ignored. */
  markRead(recipientId: string, ids?: string[]): Promise<number> {
    return ids
      ? this.notifications.markManyRead(recipientId, ids)
      : this.notifications.markAllRead(recipientId);
  }

  // ---- Helpers -----------------------------------------------------------

  private async notify(input: NotifyInput): Promise<void> {
    if (input.recipientId === input.actorId) return;
    try {
      if (
        await this.blocks.isBlockedEitherWay(input.recipientId, input.actorId)
      ) {
        return;
      }
      await this.notifications.create({
        recipientId: input.recipientId,
        actorId: input.actorId,
        type: input.type,
        postId: objectId(input.postId),
        commentId: objectId(input.commentId),
        replyId: objectId(input.replyId),
        text: snippet(input.text),
        isRead: false,
        dedupeKey: input.onceFor
          ? `${input.type}:${input.onceFor}:${input.actorId}`
          : undefined,
      });
    } catch (error) {
      // Already notified once for this subject (e.g. like, unlike, like).
      if (error instanceof DuplicateKeyError) return;
      this.warn(input.type, error);
    }
  }

  private async present(
    recipientId: string,
    items: NotificationEntity[],
  ): Promise<NotificationResponseDto[]> {
    if (items.length === 0) return [];
    const [actors, hidden] = await Promise.all([
      this.profiles.findByExternalUserIds([
        ...new Set(items.map((item) => item.actorId)),
      ]),
      this.blocks.findHiddenUserIds(recipientId),
    ]);
    const actorsById = new Map(actors.map((a) => [a.externalUserId, a]));
    const hiddenIds = new Set(hidden);

    const result: NotificationResponseDto[] = [];
    for (const item of items) {
      const actor = actorsById.get(item.actorId);
      if (!actor?.isActive || hiddenIds.has(item.actorId)) continue;
      result.push({
        id: item.id,
        type: item.type,
        actor: ProfileSummaryDto.fromEntity(actor),
        postId: item.postId?.toString() ?? null,
        commentId: item.commentId?.toString() ?? null,
        replyId: item.replyId?.toString() ?? null,
        text: item.text ?? null,
        isRead: item.isRead,
        readAt: item.readAt ?? null,
        createdAt: item.createdAt,
      });
    }
    return result;
  }

  private async quietly(what: string, run: () => Promise<void>) {
    try {
      await run();
    } catch (error) {
      this.warn(what, error);
    }
  }

  private warn(what: string, error: unknown): void {
    this.logger.warn(
      `Notification (${what}) failed: ${(error as Error).message}`,
      NotificationsService.name,
    );
  }
}

function objectId(id: string | undefined): Types.ObjectId | undefined {
  return id ? new Types.ObjectId(id) : undefined;
}

/** A comment's text for the preview; "GIF" when it is only a GIF. */
function commentText(item: CommentEntity): string {
  return item.body || (item.gif ? 'GIF' : '');
}

function snippet(text: string | undefined): string | undefined {
  const clean = text?.trim().replace(/\s+/g, ' ');
  if (!clean) return undefined;
  return clean.length > TEXT_LENGTH
    ? `${clean.slice(0, TEXT_LENGTH - 1)}…`
    : clean;
}
