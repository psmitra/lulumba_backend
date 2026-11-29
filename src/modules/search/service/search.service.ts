import { PostVisibility } from '@app-types/post.types.js';
import type { CursorMeta } from '@common/response/response.interface.js';
import { cursorMeta, parseCursorQuery } from '@common/utils/cursor.util.js';
import { BlockRepository } from '@database/repositories/block.repository.js';
import { FollowRepository } from '@database/repositories/follow.repository.js';
import { PostRepository } from '@database/repositories/post.repository.js';
import { ProfileRepository } from '@database/repositories/profile.repository.js';
import type { Post } from '@database/schemas/post.schema.js';
import type { Profile } from '@database/schemas/profile.schema.js';
import type { PostResponseDto } from '@modules/posts/dto/post-response.dto.js';
import { MEDIA_TYPE_FOR_FILTER } from '@modules/posts/posts.constants.js';
import { PostPresenter } from '@modules/posts/service/post-presenter.service.js';
import { ProfileSummaryDto } from '@modules/profiles/dto/profile-summary.dto.js';
import { Injectable } from '@nestjs/common';
import type { QueryFilter } from 'mongoose';
import type {
  SearchPostsQueryDto,
  SearchUserDto,
  SearchUsersQueryDto,
} from '../dto/search.dto.js';

// Following lists longer than this only search the most recent follows.
const MAX_FOLLOWING = 5000;

interface Page<T> {
  items: T[];
  meta: CursorMeta;
}

/**
 * Search on MongoDB. Posts: whole words in captions (the caption text
 * index; language-aware, so "shoes" also finds "shoe"). Users: the start of
 * any word in the display name or username. Both newest first, with the
 * same visibility and block rules as the feeds.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly posts: PostRepository,
    private readonly profiles: ProfileRepository,
    private readonly follows: FollowRepository,
    private readonly blocks: BlockRepository,
    private readonly presenter: PostPresenter,
  ) {}

  async searchPosts(
    callerId: string,
    query: SearchPostsQueryDto,
  ): Promise<Page<PostResponseDto>> {
    const after = parseCursorQuery(query.cursor);
    const terms = textTerms(query.q);
    if (!terms) return empty(query.limit);

    const [hidden, following] = await Promise.all([
      this.blocks.findHiddenUserIds(callerId),
      this.follows.findFollowingIds(callerId, MAX_FOLLOWING),
    ]);
    const conditions: QueryFilter<Post>[] = [
      { deletedAt: null },
      // Public posts, plus followers-only posts you are allowed to see.
      {
        $or: [
          { visibility: PostVisibility.Public },
          { authorId: { $in: [callerId, ...following] } },
        ],
      },
    ];
    if (hidden.length > 0) conditions.push({ authorId: { $nin: hidden } });
    if (query.type) {
      conditions.push({ mediaTypes: MEDIA_TYPE_FOR_FILTER[query.type] });
    }

    const page = await this.posts.findCursorPage(
      { $text: { $search: terms }, $and: conditions },
      query.limit,
      after,
    );
    return {
      items: await this.presenter.present(page.items, callerId),
      meta: cursorMeta(page, query.limit),
    };
  }

  async searchUsers(
    callerId: string,
    query: SearchUsersQueryDto,
  ): Promise<Page<SearchUserDto>> {
    const after = parseCursorQuery(query.cursor);
    const hidden = await this.blocks.findHiddenUserIds(callerId);

    // A word starting with the query: "am" finds "Ama Mensah" and
    // "kofi.amankwah", not "Sam".
    const startOfWord = new RegExp(`(^|[\\s._-])${escapeRegex(query.q)}`, 'i');
    const filter: QueryFilter<Profile> = {
      isActive: true,
      $or: [{ displayName: startOfWord }, { username: startOfWord }],
    };
    if (hidden.length > 0) filter.externalUserId = { $nin: hidden };

    const page = await this.profiles.findCursorPage(filter, query.limit, after);
    const followed = new Set(
      await this.follows.findFollowedIds(
        callerId,
        page.items.map((profile) => profile.externalUserId),
      ),
    );
    return {
      items: page.items.map((profile) => ({
        user: ProfileSummaryDto.fromEntity(profile),
        isFollowing: followed.has(profile.externalUserId),
        isMe: profile.externalUserId === callerId,
      })),
      meta: cursorMeta(page, query.limit),
    };
  }
}

/**
 * Words for `$text`. Quotes and a leading `-` have special meaning there
 * (phrase, negation), so they are dropped: every word is a plain term.
 */
function textTerms(q: string): string | null {
  const words = q
    .replace(/["\\]/g, ' ')
    .split(/\s+/)
    .map((word) => word.replace(/^-+/, ''))
    .filter((word) => word.length > 0);
  return words.length > 0 ? words.join(' ') : null;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function empty<T>(limit: number): Page<T> {
  return { items: [], meta: { limit, nextCursor: null, hasMore: false } };
}
