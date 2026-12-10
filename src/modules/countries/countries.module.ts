import { AuthModule } from '@modules/auth/auth.module.js';
import { Module } from '@nestjs/common';
import { CountriesController } from './controller/countries.controller.js';
import { CountriesService } from './service/countries.service.js';

/** GhanaWorks' country list (flags, anthems). */
@Module({
  imports: [AuthModule],
  controllers: [CountriesController],
  providers: [CountriesService],
})
export class CountriesModule {}
