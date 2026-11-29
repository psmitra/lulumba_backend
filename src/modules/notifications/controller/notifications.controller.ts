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
import type { AuthContext } from '@modules/auth/interfaces/auth-context.interface.js';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ListNotificationsQueryDto,
  MarkReadDto,
  MarkReadResultDto,
  NotificationResponseDto,
  UnreadCountDto,
} from '../dto/notification.dto.js';
import { NotificationsService } from '../service/notifications.service.js';

@ApiTags('notifications')
@ApiErrorResponses(HttpStatus.UNAUTHORIZED, HttpStatus.TOO_MANY_REQUESTS)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({
    summary: 'Your notifications, newest first',
    description:
      'Likes, comments, replies, comment likes and follows on your ' +
      'content, and @mentions. `?unread=true` for unread only.',
  })
  @ApiCursorPaginatedResponse(NotificationResponseDto)
  @ApiErrorResponses(HttpStatus.BAD_REQUEST)
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ListNotificationsQueryDto,
  ): Promise<ApiCursorResponse<NotificationResponseDto>> {
    const { items, meta } = await this.notifications.list(
      auth.externalUserId,
      query,
    );
    return cursorResponse(items, meta);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'How many notifications are unread (for a badge)' })
  @ApiSuccessResponse(UnreadCountDto)
  async unreadCount(
    @CurrentAuth() auth: AuthContext,
  ): Promise<ApiResponse<UnreadCountDto>> {
    return successResponse({
      count: await this.notifications.unreadCount(auth.externalUserId),
    });
  }

  @Post('read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Mark notifications as read',
    description: '`{ "ids": [...] }` for some, or no body for all of them.',
  })
  @ApiSuccessResponse(MarkReadResultDto)
  @ApiErrorResponses(HttpStatus.BAD_REQUEST)
  async markRead(
    @CurrentAuth() auth: AuthContext,
    @Body() { ids }: MarkReadDto,
  ): Promise<ApiResponse<MarkReadResultDto>> {
    return successResponse({
      updated: await this.notifications.markRead(auth.externalUserId, ids),
    });
  }
}
