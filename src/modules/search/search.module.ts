import { DatabaseModule } from '@database/database.module.js';
import { PostsModule } from '@modules/posts/posts.module.js';
import { Module } from '@nestjs/common';
import { SearchController } from './controller/search.controller.js';
import { SearchService } from './service/search.service.js';

/** GET /search/posts and GET /search/users. */
@Module({
  imports: [DatabaseModule, PostsModule],
  controllers: [SearchController],
  providers: [SearchService],
})
export class SearchModule {}
