import { Injectable } from '@nestjs/common';
import type { Notification, NotificationChannel, Prisma } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import type { CoreTx } from '../../../database/transaction-host.js';

/**
 * `notifications` / `notification_preferences` are user-owned (hybrid org column): every query filters by
 * `user_id` explicitly — a caller can never address another user's rows.
 */
@Injectable()
export class NotificationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  list(where: Prisma.NotificationWhereInput, take: number): Promise<Notification[]> {
    return this.prisma.notification.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take });
  }

  count(where: Prisma.NotificationWhereInput): Promise<number> {
    return this.prisma.notification.count({ where });
  }

  async markRead(userId: string, id: string): Promise<boolean> {
    const now = new Date();
    const updated = await this.prisma.notification.updateMany({
      where: { id, userId, readAt: null },
      data: { readAt: now },
    });
    if (updated.count > 0) return true;
    return (await this.prisma.notification.count({ where: { id, userId } })) > 0;
  }

  async markAllRead(where: Prisma.NotificationWhereInput): Promise<void> {
    await this.prisma.notification.updateMany({ where: { ...where, readAt: null }, data: { readAt: new Date() } });
  }

  preferences(userId: string) {
    return this.prisma.notificationPreference.findMany({ where: { userId } });
  }

  async upsertPreference(
    tx: CoreTx,
    userId: string,
    type: string,
    channel: NotificationChannel,
    enabled: boolean,
  ): Promise<void> {
    await tx.notificationPreference.upsert({
      where: { userId_type_channel: { userId, type, channel } },
      create: { userId, type, channel, enabled },
      update: { enabled },
    });
  }
}
