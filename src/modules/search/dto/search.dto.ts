import { CursorQueryDto } from '@common/dto/cursor-query.dto.js';
import { Trim } from '@common/decorators/transform.decorators.js';
import { PostTypeFilter } from '@modules/posts/posts.constants.js';
import { ProfileSummaryDto } from '@modules/profiles/dto/profile-summary.dto.js';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, Length } from 'class-validator';

class SearchQueryDto extends CursorQueryDto {
  @ApiProperty({ minLength: 2, maxLength: 100, example: 'fresh stock' })
  @Trim()
  @IsString()
  @Length(2, 100)
  q: string;
}

export class SearchPostsQueryDto extends SearchQueryDto {
  @ApiPropertyOptional({ enum: PostTypeFilter })
  @IsOptional()
  @IsEnum(PostTypeFilter)
  type?: PostTypeFilter;
}

export class SearchUsersQueryDto extends SearchQueryDto {}

/** One user in search results. */
export class SearchUserDto {
  @ApiProperty({ type: ProfileSummaryDto })
  user: ProfileSummaryDto;

  @ApiProperty({ description: 'The caller follows this user' })
  isFollowing: boolean;

  @ApiProperty({ description: 'This user is the caller' })
  isMe: boolean;
}
