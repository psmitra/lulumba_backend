import type { ProfileEntity } from '@app-types/profile.types.js';
import { ProfileSummaryDto } from '@modules/profiles/dto/profile-summary.dto.js';
import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { Trim } from '@common/decorators/transform.decorators.js';

/** Another user's profile page: who they are, counts, and your relation. */
export class UserProfileDto extends ProfileSummaryDto {
  @ApiProperty({ example: 120 })
  followersCount: number;

  @ApiProperty({ example: 87 })
  followingCount: number;

  @ApiProperty({
    example: 42,
    description:
      "Posts you can see: all of them if it's you or you follow them, " +
      'otherwise public posts only',
  })
  postsCount: number;

  @ApiProperty({ description: 'You follow them' })
  isFollowing: boolean;

  @ApiProperty({ description: 'They follow you' })
  isFollowedBy: boolean;

  @ApiProperty({ description: 'This is your own profile' })
  isMe: boolean;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'First sign-in to the social app',
  })
  joinedAt: Date;

  static build(
    profile: ProfileEntity,
    extra: Omit<UserProfileDto, keyof ProfileSummaryDto | 'joinedAt'>,
  ): UserProfileDto {
    return Object.assign(new UserProfileDto(), {
      ...ProfileSummaryDto.fromEntity(profile),
      ...extra,
      joinedAt: profile.createdAt,
    });
  }
}

/** `GET /users?username=` */
export class UsernameQueryDto {
  @ApiProperty({ example: 'kofi.asante', description: 'Case-insensitive' })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  username: string;
}
