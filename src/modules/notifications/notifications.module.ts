import { DatabaseModule } from '@database/database.module.js';
import { Module } from '@nestjs/common';
import { NotificationsController } from './controller/notifications.controller.js';
import { NotificationsService } from './service/notifications.service.js';

/**
 * In-app notifications. Imports no feature module, so follow, likes,
 * comments and posts can all import it without cycles.
 */
@Module({
  imports: [DatabaseModule],
  controllers: [NotificationsController],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
