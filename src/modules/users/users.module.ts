import { DatabaseModule } from '@database/database.module.js';
import { Module } from '@nestjs/common';
import { UsersController } from './controller/users.controller.js';
import { UsersService } from './service/users.service.js';

/** Profile pages of other users (GET /users/:userId, GET /users?username=). */
@Module({
  imports: [DatabaseModule],
  controllers: [UsersController],
  providers: [UsersService],
})
export class UsersModule {}
