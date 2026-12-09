import { CursorQueryDto } from '@common/dto/cursor-query.dto.js';
import { Trim } from '@common/decorators/transform.decorators.js';
import { GifInputDto } from '@modules/gifs/dto/gif.dto.js';
import { MentionsProperty } from '@modules/notifications/dto/mentions.decorator.js';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export const MAX_COMMENT_LENGTH = 2000;

/**
 * Text and GIF of a comment or reply. A new one needs text, a GIF or both;
 * an edit sends only what changes.
 */
export class CommentContentDto {
  @ApiPropertyOptional({
    maxLength: MAX_COMMENT_LENGTH,
    description: 'Optional when there is a GIF',
  })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(MAX_COMMENT_LENGTH)
  body?: string;

  @ApiPropertyOptional({
    type: GifInputDto,
    nullable: true,
    description:
      'A GIF from GET /gifs/search or /gifs/trending (`giphyId`), or your ' +
      'own uploaded .gif (`mediaId`). On an edit, null removes the GIF and ' +
      'leaving it out keeps it.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => GifInputDto)
  gif?: GifInputDto | null;
}

/** A new comment or reply: its text and/or GIF, and who it @mentions. */
export class CreateCommentDto extends CommentContentDto {
  @MentionsProperty()
  mentions?: string[];
}

export enum CommentSort {
  Oldest = 'oldest',
  Newest = 'newest',
}

export class ListCommentsQueryDto extends CursorQueryDto {
  @ApiPropertyOptional({ enum: CommentSort, default: CommentSort.Oldest })
  @IsOptional()
  @IsEnum(CommentSort)
  sort: CommentSort = CommentSort.Oldest;
}
