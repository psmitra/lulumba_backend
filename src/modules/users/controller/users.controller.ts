import type { ApiResponse } from '@common/response/response.interface.js';
import { successResponse } from '@common/response/response.util.js';
import {
  ApiErrorResponses,
  ApiSuccessResponse,
} from '@common/swagger/swagger.decorators.js';
import { CurrentAuth } from '@modules/auth/decorators/current-auth.decorator.js';
import type { AuthContext } from '@modules/auth/interfaces/auth-context.interface.js';
import { UserIdParamDto } from '@modules/follow/dto/user-id-param.dto.js';
import { Controller, Get, HttpStatus, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserProfileDto, UsernameQueryDto } from '../dto/user-profile.dto.js';
import { UsersService } from '../service/users.service.js';

@ApiTags('users')
@ApiErrorResponses(
  HttpStatus.UNAUTHORIZED,
  HttpStatus.NOT_FOUND,
  HttpStatus.TOO_MANY_REQUESTS,
)
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  // A query parameter, not /users/by-username/:name, so a handle can never
  // collide with /users/:userId/... routes.
  @Get()
  @ApiOperation({
    summary: 'Find a user by username (@handle)',
    description:
      'Exact, case-insensitive match, e.g. for an @mention link. Most ' +
      'GhanaWorks users have no username yet; use `/users/:userId` then.',
  })
  @ApiSuccessResponse(UserProfileDto)
  @ApiErrorResponses(HttpStatus.BAD_REQUEST)
  async byUsername(
    @CurrentAuth() auth: AuthContext,
    @Query() { username }: UsernameQueryDto,
  ): Promise<ApiResponse<UserProfileDto>> {
    return successResponse(
      await this.users.byUsername(auth.externalUserId, username),
    );
  }

  @Get(':userId')
  @ApiOperation({
    summary: "A user's profile page",
    description:
      'Name, handle, avatar, bio, follower / following / post counts and ' +
      'how you relate. Blocked or disabled users are 404.',
  })
  @ApiSuccessResponse(UserProfileDto)
  async byId(
    @CurrentAuth() auth: AuthContext,
    @Param() { userId }: UserIdParamDto,
  ): Promise<ApiResponse<UserProfileDto>> {
    return successResponse(await this.users.byId(auth.externalUserId, userId));
  }
}
