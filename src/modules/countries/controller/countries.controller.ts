import type { ApiResponse } from '@common/response/response.interface.js';
import { successResponse } from '@common/response/response.util.js';
import {
  ApiErrorResponses,
  ApiSuccessListResponse,
} from '@common/swagger/swagger.decorators.js';
import { Public } from '@modules/auth/decorators/public.decorator.js';
import { Controller, Get, HttpStatus } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CountryDto } from '../dto/country.dto.js';
import { CountriesService } from '../service/countries.service.js';

@ApiTags('countries')
@ApiErrorResponses(HttpStatus.TOO_MANY_REQUESTS, HttpStatus.SERVICE_UNAVAILABLE)
@Controller('countries')
export class CountriesController {
  constructor(private readonly countries: CountriesService) {}

  @Public()
  @Get()
  @ApiOperation({
    summary: 'All countries, with flags and national anthems',
    description:
      "GhanaWorks' country list, in its order. No sign-in needed. The files " +
      'are hosted by GhanaWorks; a URL is null when there is no file.',
  })
  @ApiSuccessListResponse(CountryDto)
  async list(): Promise<ApiResponse<CountryDto[]>> {
    return successResponse(await this.countries.list());
  }
}
