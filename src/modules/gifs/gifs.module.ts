import { DatabaseModule } from '@database/database.module.js';
import { Module } from '@nestjs/common';
import { GifsController } from './controller/gifs.controller.js';
import { GiphyClient } from './giphy.client.js';
import { GifsService } from './service/gifs.service.js';

/** GIF search (GIPHY) and the GIFs on comments. */
@Module({
  imports: [DatabaseModule],
  controllers: [GifsController],
  providers: [GiphyClient, GifsService],
  exports: [GifsService],
})
export class GifsModule {}
