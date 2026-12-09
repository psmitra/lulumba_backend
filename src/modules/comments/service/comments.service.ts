import type { CommentEntity } from '@app-types/comment.types.js';
import type { PostEntity } from '@app-types/post.types.js';
import type { CursorQueryDto } from '@common/dto/cursor-query.dto.js';
import type { CursorMeta } from '@common/response/response.interface.js';
import { cursorMeta, parseCursorQuery } from '@common/utils/cursor.util.js';
import { DuplicateKeyError } from '@common/exceptions/duplicate-key.error.js';
import { BlockRepository } from '@database/repositories/block.repository.js';
import { CommentLikeRepository } from '@database/repositories/comment-like.repository.js';
import { CommentRepository } from '@database/repositories/comment.repository.js';
import type { LikeStateDto } from '@modules/likes/dto/like-response.dto.js';
import { PostRepository } from '@database/repositories/post.repository.js';
import type { Comment, CommentGif } from '@database/schemas/comment.schema.js';
import { GifsService } from '@modules/gifs/service/gifs.service.js';
import { NotificationsService } from '@modules/notifications/service/notifications.service.js';
import { PostsService } from '@modules/posts/service/posts.service.js';
import { ProfileSummaryDto } from '@modules/profiles/dto/profile-summary.dto.js';
import { ProfilesService } from '@modules/profiles/service/profiles.service.js';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Types, type QueryFilter } from 'mongoose';
import {
  CommentSort,
  type CommentContentDto,
  type CreateCommentDto,
  type ListCommentsQueryDto,
} from '../dto/comment-input.dto.js';
import type {
  CommentResponseDto,
  ReplyResponseDto,
} from '../dto/comment-response.dto.js';

type Page<T> = { items: T[]; meta: CursorMeta };

/**
 * Comments and one level of replies, in one collection (`parentId: null`
 * for comments). `post.commentsCount` counts active comments and replies;
 * `comment.repliesCount` counts its active replies.
 *
 * Deleting a comment keeps its replies: if it has any, it stays in the list
 * as a "[deleted]" marker (no author or body) so the thread still reads.
 */
@Injectable()
export class CommentsService {
  constructor(
    private readonly comments: CommentRepository,
    private readonly commentLikes: CommentLikeRepository,
    private readonly posts: PostRepository,
    private readonly blocks: BlockRepository,
    private readonly postsService: PostsService,
    private readonly profiles: ProfilesService,
    private readonly notifications: NotificationsService,
    private readonly gifs: GifsService,
  ) {}

  // ---- Comments ---------------------------------------------------------

  async createComment(
    postId: string,
    authorId: string,
    input: CreateCommentDto,
  ): Promise<CommentResponseDto> {
    const post = await this.visiblePost(postId, authorId);
    const { body, gif } = await this.newContent(input, authorId);
    const comment = await this.comments.create({
      postId: new Types.ObjectId(post.id),
      parentId: null,
      authorId,
      body,
      gif,
    });
    await this.posts.adjustCounter(post.id, 'commentsCount', 1);
    await this.notifications.commented(authorId, post, comment);
    await this.notifications.mentioned(
      authorId,
      input.mentions,
      { postId: post.id, commentId: comment.id, text: body },
      (userId) => this.postsService.canView(post, userId),
      // The post's author already gets a "commented" notification.
      [post.authorId],
    );
    return this.presentOneComment(comment, authorId);
  }

  async listComments(
    postId: string,
    callerId: string | undefined,
    query: ListCommentsQueryDto,
  ): Promise<Page<CommentResponseDto>> {
    const after = parseCursorQuery(query.cursor);
    const post = await this.visiblePost(postId, callerId);
    const hidden = callerId
      ? await this.blocks.findHiddenUserIds(callerId)
      : [];

    const filter: QueryFilter<Comment> = {
      postId: new Types.ObjectId(post.id),
      parentId: null,
      $or: [
        { deletedAt: null, ...authorNotIn(hidden) },
        // "[deleted]" markers that still hold a thread together.
        { deletedAt: { $ne: null }, repliesCount: { $gt: 0 } },
      ],
    };
    const page = await this.comments.findCursorPage(
      filter,
      query.limit,
      after,
      query.sort === CommentSort.Newest ? 'desc' : 'asc',
    );
    return {
      items: await this.presentComments(page.items, callerId),
      meta: cursorMeta(page, query.limit),
    };
  }

  async updateComment(
    commentId: string,
    callerId: string,
    input: CommentContentDto,
  ): Promise<CommentResponseDto> {
    const updated = await this.edit(commentId, callerId, 'comment', input);
    return this.presentOneComment(updated, callerId);
  }

  async deleteComment(commentId: string, callerId: string): Promise<void> {
    const comment = await this.ownItem(commentId, callerId, 'comment');
    if (await this.comments.softDelete(commentId, callerId)) {
      await this.posts.adjustCounter(
        comment.postId.toString(),
        'commentsCount',
        -1,
      );
      await this.notifications.removeForComment(commentId);
    }
  }

  // ---- Replies ----------------------------------------------------------

  async createReply(
    commentId: string,
    authorId: string,
    input: CreateCommentDto,
  ): Promise<ReplyResponseDto> {
    const parent = await this.comments.findActiveById(commentId);
    if (!parent) {
      throw new NotFoundException('Comment not found');
    }
    if (parent.parentId) {
      throw new BadRequestException(
        'Replies are one level deep: reply to the comment instead',
      );
    }
    const post = await this.visiblePost(parent.postId.toString(), authorId);
    if (await this.blocks.isBlockedEitherWay(authorId, parent.authorId)) {
      throw new ForbiddenException('You cannot reply to this comment');
    }

    const { body, gif } = await this.newContent(input, authorId);
    const reply = await this.comments.create({
      postId: new Types.ObjectId(post.id),
      parentId: new Types.ObjectId(parent.id),
      authorId,
      body,
      gif,
    });
    await Promise.all([
      this.comments.incrementReplies(parent.id, 1),
      this.posts.adjustCounter(post.id, 'commentsCount', 1),
    ]);
    await this.notifications.replied(authorId, parent, reply);
    await this.notifications.mentioned(
      authorId,
      input.mentions,
      {
        postId: post.id,
        commentId: parent.id,
        replyId: reply.id,
        text: body,
      },
      (userId) => this.postsService.canView(post, userId),
      // The comment's author already gets a "replied" notification.
      [parent.authorId],
    );
    return this.presentOneReply(reply, authorId);
  }

  /** Oldest first: a thread reads top to bottom. */
  async listReplies(
    commentId: string,
    callerId: string | undefined,
    query: CursorQueryDto,
  ): Promise<Page<ReplyResponseDto>> {
    const after = parseCursorQuery(query.cursor);
    const parent = await this.comments.findById(commentId);
    // A deleted comment still shows its remaining replies.
    if (
      !parent ||
      parent.parentId ||
      (parent.deletedAt && parent.repliesCount === 0)
    ) {
      throw new NotFoundException('Comment not found');
    }
    await this.visiblePost(parent.postId.toString(), callerId);
    const hidden = callerId
      ? await this.blocks.findHiddenUserIds(callerId)
      : [];

    const page = await this.comments.findCursorPage(
      {
        parentId: new Types.ObjectId(parent.id),
        deletedAt: null,
        ...authorNotIn(hidden),
      },
      query.limit,
      after,
      'asc',
    );
    return {
      items: await this.presentReplies(page.items, callerId),
      meta: cursorMeta(page, query.limit),
    };
  }

  async updateReply(
    replyId: string,
    callerId: string,
    input: CommentContentDto,
  ): Promise<ReplyResponseDto> {
    const updated = await this.edit(replyId, callerId, 'reply', input);
    return this.presentOneReply(updated, callerId);
  }

  async deleteReply(replyId: string, callerId: string): Promise<void> {
    const reply = await this.ownItem(replyId, callerId, 'reply');
    if (await this.comments.softDelete(replyId, callerId)) {
      await Promise.all([
        this.comments.incrementReplies(reply.parentId!.toString(), -1),
        this.posts.adjustCounter(reply.postId.toString(), 'commentsCount', -1),
        this.notifications.removeForReply(replyId),
      ]);
    }
  }

  // ---- Likes on comments and replies -----------------------------------

  /**
   * Idempotent: the unique (commentId, userId) index allows one like, and
   * the counter only moves when a like was actually created. Needs the
   * post to be visible and no block with the comment's author.
   */
  async likeItem(
    id: string,
    userId: string,
    kind: 'comment' | 'reply',
  ): Promise<LikeStateDto> {
    const item = await this.activeItem(id, kind);
    await this.visiblePost(item.postId.toString(), userId);
    if (await this.blocks.isBlockedEitherWay(userId, item.authorId)) {
      throw new ForbiddenException(`You cannot like this ${kind}`);
    }
    try {
      await this.commentLikes.create({
        commentId: new Types.ObjectId(item.id),
        userId,
      });
    } catch (error) {
      if (error instanceof DuplicateKeyError) {
        return { liked: true, likesCount: item.likesCount };
      }
      throw error;
    }
    const likesCount = await this.comments.adjustLikes(item.id, 1);
    await this.notifications.commentLiked(userId, item);
    return { liked: true, likesCount };
  }

  /** Idempotent, and works even if the post became hidden to the caller. */
  async unlikeItem(
    id: string,
    userId: string,
    kind: 'comment' | 'reply',
  ): Promise<LikeStateDto> {
    const item = await this.activeItem(id, kind);
    const removed = await this.commentLikes.deletePair(item.id, userId);
    return {
      liked: false,
      likesCount: removed
        ? await this.comments.adjustLikes(item.id, -1)
        : item.likesCount,
    };
  }

  // ---- Helpers ----------------------------------------------------------

  /** Text and GIF of a new comment or reply: at least one of them. */
  private async newContent(
    input: CommentContentDto,
    authorId: string,
  ): Promise<{ body: string; gif: CommentGif | null }> {
    const body = input.body ?? '';
    const gif = input.gif ? await this.gifs.resolve(input.gif, authorId) : null;
    if (!body && !gif) {
      throw new BadRequestException('Write something or add a GIF');
    }
    return { body, gif };
  }

  /**
   * The author's edit: only the fields sent change (`gif: null` removes
   * the GIF), and the result still needs text or a GIF.
   */
  private async edit(
    id: string,
    callerId: string,
    kind: 'comment' | 'reply',
    input: CommentContentDto,
  ): Promise<CommentEntity> {
    const item = await this.ownItem(id, callerId, kind);
    if (input.body === undefined && input.gif === undefined) {
      throw new BadRequestException('Send body, gif or both');
    }
    const gif =
      input.gif === undefined || input.gif === null
        ? input.gif
        : await this.gifs.resolve(input.gif, callerId);
    const body = input.body ?? item.body ?? '';
    if (!body && !(gif === undefined ? item.gif : gif)) {
      throw new BadRequestException('Write something or add a GIF');
    }
    const updated = await this.comments.updateContent(id, callerId, {
      body: input.body,
      gif,
    });
    if (!updated) {
      throw new NotFoundException(
        `${kind === 'comment' ? 'Comment' : 'Reply'} not found`,
      );
    }
    return updated;
  }

  /** An active comment (or reply); the wrong kind for the route is 404. */
  private async activeItem(
    id: string,
    kind: 'comment' | 'reply',
  ): Promise<CommentEntity> {
    const item = await this.comments.findActiveById(id);
    if (!item || (kind === 'comment') !== (item.parentId === null)) {
      throw new NotFoundException(
        `${kind === 'comment' ? 'Comment' : 'Reply'} not found`,
      );
    }
    return item;
  }

  /** Ids of `items` the caller has liked (none when signed out). */
  private async likedBy(
    items: CommentEntity[],
    callerId?: string,
  ): Promise<Set<string>> {
    if (!callerId || items.length === 0) {
      return new Set();
    }
    return new Set(
      await this.commentLikes.findLikedIds(
        callerId,
        items.map((item) => item.id),
      ),
    );
  }

  /** Posts the caller can't see (or blocked authors) behave as missing. */
  private async visiblePost(
    postId: string,
    callerId: string | undefined,
  ): Promise<PostEntity> {
    const post = await this.posts.findActiveById(postId);
    if (!post || !(await this.postsService.canView(post, callerId))) {
      throw new NotFoundException('Post not found');
    }
    return post;
  }

  /**
   * An active comment (or reply) by the caller. A reply id on a comment
   * route, or the other way round, is not found.
   */
  private async ownItem(
    id: string,
    callerId: string,
    kind: 'comment' | 'reply',
  ): Promise<CommentEntity> {
    const label = kind === 'comment' ? 'Comment' : 'Reply';
    const item = await this.comments.findActiveById(id);
    if (!item || (kind === 'comment') !== (item.parentId === null)) {
      throw new NotFoundException(`${label} not found`);
    }
    if (item.authorId !== callerId) {
      throw new ForbiddenException(`Only the author can change this ${kind}`);
    }
    return item;
  }

  private async authorsOf(items: CommentEntity[]) {
    const profiles = await this.profiles.findByExternalUserIds([
      ...new Set(items.map((item) => item.authorId)),
    ]);
    return new Map(
      profiles.map((profile) => [profile.externalUserId, profile]),
    );
  }

  /** Active comments by disabled profiles are left out. */
  private async presentComments(
    comments: CommentEntity[],
    callerId?: string,
  ): Promise<CommentResponseDto[]> {
    const [authors, liked] = await Promise.all([
      this.authorsOf(comments),
      this.likedBy(comments, callerId),
    ]);
    const result: CommentResponseDto[] = [];
    for (const comment of comments) {
      const isDeleted = !!comment.deletedAt;
      const author = authors.get(comment.authorId);
      if (!isDeleted && !author?.isActive) continue;
      result.push({
        id: comment.id,
        postId: comment.postId.toString(),
        user:
          isDeleted || !author ? null : ProfileSummaryDto.fromEntity(author),
        body: isDeleted ? null : (comment.body ?? ''),
        gif: isDeleted ? null : this.gifs.present(comment.gif),
        repliesCount: comment.repliesCount,
        // A "[deleted]" marker shows no likes.
        likesCount: isDeleted ? 0 : (comment.likesCount ?? 0),
        isLiked: !isDeleted && liked.has(comment.id),
        isDeleted,
        isEdited: !isDeleted && !!comment.editedAt,
        isMine: !isDeleted && comment.authorId === callerId,
        createdAt: comment.createdAt,
      });
    }
    return result;
  }

  private async presentReplies(
    replies: CommentEntity[],
    callerId?: string,
  ): Promise<ReplyResponseDto[]> {
    const [authors, liked] = await Promise.all([
      this.authorsOf(replies),
      this.likedBy(replies, callerId),
    ]);
    const result: ReplyResponseDto[] = [];
    for (const reply of replies) {
      const author = authors.get(reply.authorId);
      if (!author?.isActive) continue;
      result.push({
        id: reply.id,
        commentId: reply.parentId!.toString(),
        postId: reply.postId.toString(),
        user: ProfileSummaryDto.fromEntity(author),
        body: reply.body ?? '',
        gif: this.gifs.present(reply.gif),
        likesCount: reply.likesCount ?? 0,
        isLiked: liked.has(reply.id),
        isEdited: !!reply.editedAt,
        isMine: reply.authorId === callerId,
        createdAt: reply.createdAt,
      });
    }
    return result;
  }

  private async presentOneComment(
    comment: CommentEntity,
    callerId: string,
  ): Promise<CommentResponseDto> {
    const [response] = await this.presentComments([comment], callerId);
    if (!response) throw new NotFoundException('Comment not found');
    return response;
  }

  private async presentOneReply(
    reply: CommentEntity,
    callerId: string,
  ): Promise<ReplyResponseDto> {
    const [response] = await this.presentReplies([reply], callerId);
    if (!response) throw new NotFoundException('Reply not found');
    return response;
  }
}

function authorNotIn(hidden: string[]): QueryFilter<Comment> {
  return hidden.length > 0 ? { authorId: { $nin: hidden } } : {};
}
