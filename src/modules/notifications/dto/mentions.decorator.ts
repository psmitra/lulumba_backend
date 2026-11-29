import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { MAX_MENTIONS } from '../service/notifications.service.js';

/**
 * `mentions`: GhanaWorks user ids of the people @mentioned in the text.
 * The client resolves @names to users (its suggestions list), so the
 * server never parses handles; each mentioned user gets a notification.
 */
export function MentionsProperty(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      type: [String],
      maxItems: MAX_MENTIONS,
      example: ['5002'],
      description:
        'User ids of the people @mentioned in the text. Each is notified ' +
        "once, unless they can't see the post.",
    }),
    IsOptional(),
    IsArray(),
    ArrayMaxSize(MAX_MENTIONS),
    IsString({ each: true }),
    IsNotEmpty({ each: true }),
    MaxLength(64, { each: true }),
  );
}
