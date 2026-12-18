import {
  listNotificationsQuerySchema,
  readAllBodySchema,
  unreadCountQuerySchema,
  updateNotificationPreferencesSchema,
} from '@nexuscore/contracts';
import { createZodDto } from '@nexuscore/service-kit';

export class ListNotificationsQueryDto extends createZodDto(listNotificationsQuerySchema) {}
export class UnreadCountQueryDto extends createZodDto(unreadCountQuerySchema) {}
export class ReadAllDto extends createZodDto(readAllBodySchema) {}
export class UpdateNotificationPreferencesDto extends createZodDto(updateNotificationPreferencesSchema) {}
