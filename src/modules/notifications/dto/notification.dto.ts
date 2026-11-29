import { NotificationType } from '@app-types/notification.types.js';
import { CursorQueryDto } from '@common/dto/cursor-query.dto.js';
import { ProfileSummaryDto } from '@modules/profiles/dto/profile-summary.dto.js';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsMongoId,
  IsOptional,
} from 'class-validator';

export class NotificationResponseDto {
  @ApiProperty({ example: '665f1c2e8b3a4d0012ab34cd' })
  id: string;

  @ApiProperty({
    enum: NotificationType,
    description:
      '`new_follower`; `post_like`, `post_comment` on your post; ' +
      '`comment_reply`, `comment_like` on your comment or reply; `mention`',
  })
  type: NotificationType;

  @ApiProperty({ type: ProfileSummaryDto, description: 'Who did it' })
  actor: ProfileSummaryDto;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null for follows',
  })
  postId: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The comment; for a reply, its top-level comment',
  })
  commentId: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Set when it is about a reply',
  })
  replyId: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Short quote of the comment, reply or caption (≤ 140 chars)',
  })
  text: string | null;

  @ApiProperty()
  isRead: boolean;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  readAt: Date | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;
}

export class ListNotificationsQueryDto extends CursorQueryDto {
  @ApiPropertyOptional({ description: 'Only unread notifications' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  unread?: boolean;
}

export class MarkReadDto {
  @ApiPropertyOptional({
    type: [String],
    maxItems: 100,
    example: ['665f1c2e8b3a4d0012ab34cd'],
    description: 'Notifications to mark as read. Omit to mark all as read.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsMongoId({ each: true })
  ids?: string[];
}

export class UnreadCountDto {
  @ApiProperty({ example: 3 })
  count: number;
}

export class MarkReadResultDto {
  @ApiProperty({ example: 3, description: 'How many were newly marked read' })
  updated: number;
}
