import type { ProfileEntity } from '@app-types/profile.types.js';
import { PostVisibility } from '@app-types/post.types.js';
import { BlockRepository } from '@database/repositories/block.repository.js';
import { FollowRepository } from '@database/repositories/follow.repository.js';
import { PostRepository } from '@database/repositories/post.repository.js';
import { ProfileRepository } from '@database/repositories/profile.repository.js';
import type { Post } from '@database/schemas/post.schema.js';
import { Injectable, NotFoundException } from '@nestjs/common';
import type { QueryFilter } from 'mongoose';
import { UserProfileDto } from '../dto/user-profile.dto.js';

/**
 * Profile pages of other users. Disabled profiles, and users blocked either
 * way with the caller, are reported as not found.
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly profiles: ProfileRepository,
    private readonly follows: FollowRepository,
    private readonly posts: PostRepository,
    private readonly blocks: BlockRepository,
  ) {}

  async byId(callerId: string, userId: string): Promise<UserProfileDto> {
    return this.present(
      callerId,
      await this.profiles.findByExternalUserId(userId),
    );
  }

  async byUsername(
    callerId: string,
    username: string,
  ): Promise<UserProfileDto> {
    return this.present(callerId, await this.profiles.findByUsername(username));
  }

  private async present(
    callerId: string,
    profile: ProfileEntity | null,
  ): Promise<UserProfileDto> {
    const userId = profile?.externalUserId;
    if (
      !profile?.isActive ||
      !userId ||
      (userId !== callerId &&
        (await this.blocks.isBlockedEitherWay(callerId, userId)))
    ) {
      throw new NotFoundException('User not found');
    }

    const isMe = userId === callerId;
    const [followersCount, followingCount, isFollowing, isFollowedBy] =
      await Promise.all([
        this.follows.count({ followingId: userId }),
        this.follows.count({ followerId: userId }),
        isMe
          ? false
          : this.follows.exists({ followerId: callerId, followingId: userId }),
        isMe
          ? false
          : this.follows.exists({ followerId: userId, followingId: callerId }),
      ]);

    // Same rule as listing their posts: followers-only posts count only for
    // the author and their followers.
    const postFilter: QueryFilter<Post> = { authorId: userId, deletedAt: null };
    if (!isMe && !isFollowing) {
      postFilter.visibility = PostVisibility.Public;
    }
    const postsCount = await this.posts.count(postFilter);

    return UserProfileDto.build(profile, {
      followersCount,
      followingCount,
      postsCount,
      isFollowing,
      isFollowedBy,
      isMe,
    });
  }
}
