import type { ApiCursorResponse } from '@common/response/response.interface.js';
import { cursorResponse } from '@common/response/response.util.js';
import {
  ApiCursorPaginatedResponse,
  ApiErrorResponses,
} from '@common/swagger/swagger.decorators.js';
import { CurrentAuth } from '@modules/auth/decorators/current-auth.decorator.js';
import type { AuthContext } from '@modules/auth/interfaces/auth-context.interface.js';
import { PostResponseDto } from '@modules/posts/dto/post-response.dto.js';
import { Controller, Get, HttpStatus, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  SearchPostsQueryDto,
  SearchUserDto,
  SearchUsersQueryDto,
} from '../dto/search.dto.js';
import { SearchService } from '../service/search.service.js';

/**
 * Two lists, so each pages with its own cursor. An "All" tab calls both
 * with the same `q`.
 */
@ApiTags('search')
@ApiErrorResponses(
  HttpStatus.BAD_REQUEST,
  HttpStatus.UNAUTHORIZED,
  HttpStatus.TOO_MANY_REQUESTS,
)
@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get('posts')
  @ApiOperation({
    summary: 'Search posts by caption, newest first',
    description:
      'Whole words, any order, case-insensitive; "shoes" also finds "shoe". ' +
      'Only posts you may see. `?type=photo|video|document` narrows it ' +
      'like the feed sections.',
  })
  @ApiCursorPaginatedResponse(PostResponseDto)
  async posts(
    @CurrentAuth() auth: AuthContext,
    @Query() query: SearchPostsQueryDto,
  ): Promise<ApiCursorResponse<PostResponseDto>> {
    const { items, meta } = await this.search.searchPosts(
      auth.externalUserId,
      query,
    );
    return cursorResponse(items, meta);
  }

  @Get('users')
  @ApiOperation({
    summary: 'Search users by name or username',
    description:
      'Matches the start of any word, case-insensitive: "am" finds ' +
      '"Ama Mensah". Blocked and disabled users are left out.',
  })
  @ApiCursorPaginatedResponse(SearchUserDto)
  async users(
    @CurrentAuth() auth: AuthContext,
    @Query() query: SearchUsersQueryDto,
  ): Promise<ApiCursorResponse<SearchUserDto>> {
    const { items, meta } = await this.search.searchUsers(
      auth.externalUserId,
      query,
    );
    return cursorResponse(items, meta);
  }
}
