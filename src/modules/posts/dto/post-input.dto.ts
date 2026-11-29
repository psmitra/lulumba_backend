import { PostVisibility } from '@app-types/post.types.js';
import { Trim } from '@common/decorators/transform.decorators.js';
import { MAX_POST_ATTACHMENTS } from '@database/schemas/post.schema.js';
import { MentionsProperty } from '@modules/notifications/dto/mentions.decorator.js';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class AttachmentInputDto {
  @ApiProperty({ example: '665f1c2e8b3a4d0012ab34cd' })
  @IsMongoId()
  mediaId: string;

  @ApiProperty({ minimum: 0, example: 0, description: 'Display order' })
  @IsInt()
  @Min(0)
  @Max(1000)
  sortOrder: number;
}

export class CreatePostDto {
  @ApiPropertyOptional({
    maxLength: 2200,
    example: 'Fresh stock just arrived! 🐠',
  })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2200)
  caption?: string;

  @ApiProperty({ enum: PostVisibility })
  @IsEnum(PostVisibility)
  visibility: PostVisibility;

  @ApiPropertyOptional({
    type: [AttachmentInputDto],
    maxItems: MAX_POST_ATTACHMENTS,
    description:
      'Your own uploads, in status `ready`. Omit or send `[]` for a ' +
      'text-only post, which then needs a caption.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_POST_ATTACHMENTS)
  @ValidateNested({ each: true })
  @Type(() => AttachmentInputDto)
  attachments?: AttachmentInputDto[];

  @MentionsProperty()
  mentions?: string[];

  @ApiPropertyOptional({
    minLength: 8,
    maxLength: 128,
    example: '3f2b8c1e-6a4d-4e2f-9b7a-1c5d8e9f0a2b',
    description:
      'Optional. Any unique string of 8-128 characters per new post (a UUID ' +
      'works well). Retrying with the same key returns the post already ' +
      'created instead of a duplicate. Omit it if you do not retry.',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  idempotencyKey?: string;
}

export class UpdatePostDto {
  @ApiPropertyOptional({
    maxLength: 2200,
    description: 'Empty string clears it',
  })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2200)
  caption?: string;

  @ApiPropertyOptional({ enum: PostVisibility })
  @IsOptional()
  @IsEnum(PostVisibility)
  visibility?: PostVisibility;

  @ApiPropertyOptional({
    type: [AttachmentInputDto],
    description:
      "The new order of the post's existing attachments. Leave one out to " +
      'remove it; new media cannot be added here. `[]` removes them all, ' +
      'if the post keeps a caption.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_POST_ATTACHMENTS)
  @ValidateNested({ each: true })
  @Type(() => AttachmentInputDto)
  attachments?: AttachmentInputDto[];
}
