import { Module } from '@nestjs/common';

import { NotificationsService } from './application/notifications.service.js';
import { NotificationsController } from './controllers/notifications.controller.js';
import { NotificationsRepository } from './infrastructure/notifications.repository.js';

/** NotificationsModule (P7-3): `/me/notifications*`, `/me/notification-preferences`; ingest/delivery run in the worker. */
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, NotificationsRepository],
})
export class NotificationsModule {}
