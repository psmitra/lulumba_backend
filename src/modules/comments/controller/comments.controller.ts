import { CursorQueryDto } from '@common/dto/cursor-query.dto.js';
import { ParseObjectIdPipe } from '@common/pipes/parse-object-id.pipe.js';
import type {
  ApiCursorResponse,
  ApiResponse,
} from '@common/response/response.interface.js';
import {
  cursorResponse,
  successResponse,
} from '@common/response/response.util.js';
import {
  ApiCursorPaginatedResponse,
  ApiErrorResponses,
  ApiSuccessResponse,
} from '@common/swagger/swagger.decorators.js';
import { CurrentAuth } from '@modules/auth/decorators/current-auth.decorator.js';
import {
  OptionalAuth,
  OptionalCurrentAuth,
} from '@modules/auth/decorators/optional-auth.decorator.js';
import type { AuthContext } from '@modules/auth/interfaces/auth-context.interface.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { LikeStateDto } from '@modules/likes/dto/like-response.dto.js';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import {
  CommentContentDto,
  CreateCommentDto,
  ListCommentsQueryDto,
} from '../dto/comment-input.dto.js';
import {
  CommentResponseDto,
  DeleteCommentResponseDto,
  ReplyResponseDto,
} from '../dto/comment-response.dto.js';
import { CommentsService } from '../service/comments.service.js';

const EXAMPLE_ID = '665f1c2e8b3a4d0012ab34cd';
const DELETED = { deleted: true as const };
const GIF_NOTE =
  'Needs `body`, `gif` or both. `gif` is `{ giphyId }` from GET ' +
  '/gifs/search or /gifs/trending, or `{ mediaId }` of your own .gif ' +
  'uploaded with POST /media/uploads. 503 when a GIPHY GIF is sent while ' +
  'GIF search is off or GIPHY is down.';
const EDIT_NOTE =
  'Send only what changes: `body`, `gif` (null removes it) or both. ' +
  'It must still have text or a GIF.';

/** Comments on a post: /posts/{postId}/comments */
@ApiTags('comments')
@ApiParam({ name: 'postId', example: EXAMPLE_ID })
@ApiErrorResponses(
  HttpStatus.BAD_REQUEST,
  HttpStatus.NOT_FOUND,
  HttpStatus.TOO_MANY_REQUESTS,
)
@Controller('posts/:postId/comments')
export class PostCommentsController {
  constructor(private readonly comments: CommentsService) {}

  @Post()
  @ApiOperation({
    summary: 'Comment on a post',
    description: GIF_NOTE,
  })
  @ApiSuccessResponse(CommentResponseDto, { status: HttpStatus.CREATED })
  @ApiErrorResponses(HttpStatus.UNAUTHORIZED, HttpStatus.SERVICE_UNAVAILABLE)
  async create(
    @CurrentAuth() auth: AuthContext,
    @Param('postId', ParseObjectIdPipe) postId: string,
    @Body() input: CreateCommentDto,
  ): Promise<ApiResponse<CommentResponseDto>> {
    return successResponse(
      await this.comments.createComment(postId, auth.externalUserId, input),
      'Comment added',
    );
  }

  @Get()
  @OptionalAuth()
  @ApiOperation({
    summary: "A post's comments",
    description:
      'Top-level comments only, with `repliesCount`; fetch replies from ' +
      'GET /comments/{commentId}/replies. Public posts work signed out.',
  })
  @ApiCursorPaginatedResponse(CommentResponseDto)
  async list(
    @OptionalCurrentAuth() auth: AuthContext | undefined,
    @Param('postId', ParseObjectIdPipe) postId: string,
    @Query() query: ListCommentsQueryDto,
  ): Promise<ApiCursorResponse<CommentResponseDto>> {
    const { items, meta } = await this.comments.listComments(
      postId,
      auth?.externalUserId,
      query,
    );
    return cursorResponse(items, meta);
  }
}

/** One comment, and its replies: /comments/{commentId} */
@ApiTags('comments')
@ApiParam({ name: 'commentId', example: EXAMPLE_ID })
@ApiErrorResponses(
  HttpStatus.BAD_REQUEST,
  HttpStatus.NOT_FOUND,
  HttpStatus.TOO_MANY_REQUESTS,
)
@Controller('comments/:commentId')
export class CommentsController {
  constructor(private readonly comments: CommentsService) {}

  @Patch()
  @ApiOperation({ summary: 'Edit your comment', description: EDIT_NOTE })
  @ApiSuccessResponse(CommentResponseDto)
  @ApiErrorResponses(
    HttpStatus.UNAUTHORIZED,
    HttpStatus.FORBIDDEN,
    HttpStatus.SERVICE_UNAVAILABLE,
  )
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('commentId', ParseObjectIdPipe) commentId: string,
    @Body() input: CommentContentDto,
  ): Promise<ApiResponse<CommentResponseDto>> {
    return successResponse(
      await this.comments.updateComment(commentId, auth.externalUserId, input),
      'Comment updated',
    );
  }

  @Delete()
  @ApiOperation({
    summary: 'Delete your comment',
    description:
      'Replies are kept: a comment with replies stays in the list as ' +
      '`isDeleted: true` without author or body.',
  })
  @ApiSuccessResponse(DeleteCommentResponseDto)
  @ApiErrorResponses(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('commentId', ParseObjectIdPipe) commentId: string,
  ): Promise<ApiResponse<DeleteCommentResponseDto>> {
    await this.comments.deleteComment(commentId, auth.externalUserId);
    return successResponse(DELETED, 'Comment deleted');
  }

  @Put('like')
  @ApiOperation({
    summary: 'Like a comment (idempotent)',
    description: 'Liking twice keeps one like and the same count.',
  })
  @ApiSuccessResponse(LikeStateDto)
  @ApiErrorResponses(HttpStatus.UNAUTHORIZED, HttpStatus.FORBIDDEN)
  async like(
    @CurrentAuth() auth: AuthContext,
    @Param('commentId', ParseObjectIdPipe) commentId: string,
  ): Promise<ApiResponse<LikeStateDto>> {
    return successResponse(
      await this.comments.likeItem(commentId, auth.externalUserId, 'comment'),
      'Liked',
    );
  }

  @Delete('like')
  @ApiOperation({ summary: 'Remove your like from a comment (idempotent)' })
  @ApiSuccessResponse(LikeStateDto)
  @ApiErrorResponses(HttpStatus.UNAUTHORIZED)
  async unlike(
    @CurrentAuth() auth: AuthContext,
    @Param('commentId', ParseObjectIdPipe) commentId: string,
  ): Promise<ApiResponse<LikeStateDto>> {
    return successResponse(
      await this.comments.unlikeItem(commentId, auth.externalUserId, 'comment'),
      'Like removed',
    );
  }

  @Post('replies')
  @ApiOperation({
    summary: 'Reply to a comment (one level deep)',
    description: GIF_NOTE,
  })
  @ApiSuccessResponse(ReplyResponseDto, { status: HttpStatus.CREATED })
  @ApiErrorResponses(
    HttpStatus.UNAUTHORIZED,
    HttpStatus.FORBIDDEN,
    HttpStatus.SERVICE_UNAVAILABLE,
  )
  async reply(
    @CurrentAuth() auth: AuthContext,
    @Param('commentId', ParseObjectIdPipe) commentId: string,
    @Body() input: CreateCommentDto,
  ): Promise<ApiResponse<ReplyResponseDto>> {
    return successResponse(
      await this.comments.createReply(commentId, auth.externalUserId, input),
      'Reply added',
    );
  }

  @Get('replies')
  @OptionalAuth()
  @ApiOperation({ summary: "A comment's replies, oldest first" })
  @ApiCursorPaginatedResponse(ReplyResponseDto)
  async replies(
    @OptionalCurrentAuth() auth: AuthContext | undefined,
    @Param('commentId', ParseObjectIdPipe) commentId: string,
    @Query() query: CursorQueryDto,
  ): Promise<ApiCursorResponse<ReplyResponseDto>> {
    const { items, meta } = await this.comments.listReplies(
      commentId,
      auth?.externalUserId,
      query,
    );
    return cursorResponse(items, meta);
  }
}

/** One reply: /replies/{replyId} */
@ApiTags('comments')
@ApiParam({ name: 'replyId', example: EXAMPLE_ID })
@ApiErrorResponses(
  HttpStatus.BAD_REQUEST,
  HttpStatus.UNAUTHORIZED,
  HttpStatus.FORBIDDEN,
  HttpStatus.NOT_FOUND,
  HttpStatus.TOO_MANY_REQUESTS,
)
@Controller('replies/:replyId')
export class RepliesController {
  constructor(private readonly comments: CommentsService) {}

  @Patch()
  @ApiOperation({ summary: 'Edit your reply', description: EDIT_NOTE })
  @ApiSuccessResponse(ReplyResponseDto)
  @ApiErrorResponses(HttpStatus.SERVICE_UNAVAILABLE)
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('replyId', ParseObjectIdPipe) replyId: string,
    @Body() input: CommentContentDto,
  ): Promise<ApiResponse<ReplyResponseDto>> {
    return successResponse(
      await this.comments.updateReply(replyId, auth.externalUserId, input),
      'Reply updated',
    );
  }

  @Delete()
  @ApiOperation({ summary: 'Delete your reply' })
  @ApiSuccessResponse(DeleteCommentResponseDto)
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('replyId', ParseObjectIdPipe) replyId: string,
  ): Promise<ApiResponse<DeleteCommentResponseDto>> {
    await this.comments.deleteReply(replyId, auth.externalUserId);
    return successResponse(DELETED, 'Reply deleted');
  }

  @Put('like')
  @ApiOperation({
    summary: 'Like a reply (idempotent)',
    description: 'Liking twice keeps one like and the same count.',
  })
  @ApiSuccessResponse(LikeStateDto)
  async like(
    @CurrentAuth() auth: AuthContext,
    @Param('replyId', ParseObjectIdPipe) replyId: string,
  ): Promise<ApiResponse<LikeStateDto>> {
    return successResponse(
      await this.comments.likeItem(replyId, auth.externalUserId, 'reply'),
      'Liked',
    );
  }

  @Delete('like')
  @ApiOperation({ summary: 'Remove your like from a reply (idempotent)' })
  @ApiSuccessResponse(LikeStateDto)
  async unlike(
    @CurrentAuth() auth: AuthContext,
    @Param('replyId', ParseObjectIdPipe) replyId: string,
  ): Promise<ApiResponse<LikeStateDto>> {
    return successResponse(
      await this.comments.unlikeItem(replyId, auth.externalUserId, 'reply'),
      'Like removed',
    );
  }
}
