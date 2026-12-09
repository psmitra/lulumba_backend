import type { ApiResponse } from '@common/response/response.interface.js';
import { successResponse } from '@common/response/response.util.js';
import {
  ApiErrorResponses,
  ApiSuccessResponse,
} from '@common/swagger/swagger.decorators.js';
import { Controller, Get, HttpStatus, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  GifPageDto,
  SearchGifsQueryDto,
  TrendingGifsQueryDto,
} from '../dto/gif.dto.js';
import { GifsService } from '../service/gifs.service.js';

const ABOUT =
  'GIFs from GIPHY to put on a comment or reply: send the chosen ' +
  '`giphyId` as `gif.giphyId`. Show GIPHY\'s attribution ("Powered by ' +
  'GIPHY") with the picker. 503 when GIF search is off or GIPHY is down.';

/** GIPHY search for the comment GIF picker: /gifs */
@ApiTags('gifs')
@ApiErrorResponses(
  HttpStatus.BAD_REQUEST,
  HttpStatus.UNAUTHORIZED,
  HttpStatus.TOO_MANY_REQUESTS,
  HttpStatus.SERVICE_UNAVAILABLE,
)
@Controller('gifs')
export class GifsController {
  constructor(private readonly gifs: GifsService) {}

  @Get('trending')
  @ApiOperation({ summary: 'Trending GIFs', description: ABOUT })
  @ApiSuccessResponse(GifPageDto)
  async trending(
    @Query() { limit, offset }: TrendingGifsQueryDto,
  ): Promise<ApiResponse<GifPageDto>> {
    return successResponse(
      await this.gifs.trending(limit, offset),
      'Trending GIFs',
    );
  }

  @Get('search')
  @ApiOperation({ summary: 'Search GIFs', description: ABOUT })
  @ApiSuccessResponse(GifPageDto)
  async search(
    @Query() { q, limit, offset }: SearchGifsQueryDto,
  ): Promise<ApiResponse<GifPageDto>> {
    return successResponse(
      await this.gifs.search(q, limit, offset),
      'GIF search results',
    );
  }
}
