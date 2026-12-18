/** NotificationsService (P7-3): the caller's in-app notifications and channel preferences. */
import { Injectable } from '@nestjs/common';
import {
  type ListNotificationsQuery,
  NOTIFICATION_TYPES,
  type NotificationPreferenceView,
  type NotificationView,
  type UpdateNotificationPreferences,
} from '@nexuscore/contracts';
import type { Notification, Prisma } from '@nexuscore/db-core';
import { AppException, type PaginatedResult, paginated } from '@nexuscore/service-kit';

import { TransactionHost } from '../../../database/transaction-host.js';
import { decodeAuditCursor, encodeAuditCursor } from '../../audit-logs/domain/audit-query.js';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import { isChannelEnabled } from '../domain/preferences.js';
import { NotificationsRepository } from '../infrastructure/notifications.repository.js';

const CHANNEL = { in_app: 'IN_APP', email: 'EMAIL' } as const;

const toView = (n: Notification): NotificationView => ({
  id: n.id,
  organizationId: n.organizationId,
  type: n.type,
  title: n.title,
  body: n.body,
  actionUrl: n.actionUrl,
  data: (n.data as Record<string, unknown> | null) ?? null,
  readAt: n.readAt?.toISOString() ?? null,
  createdAt: n.createdAt.toISOString(),
});

@Injectable()
export class NotificationsService {
  constructor(
    private readonly repository: NotificationsRepository,
    private readonly transactions: TransactionHost,
  ) {}

  private scope(principal: AuthPrincipal, organizationId?: string): Prisma.NotificationWhereInput {
    return { userId: principal.userId, archivedAt: null, ...(organizationId ? { organizationId } : {}) };
  }

  async list(principal: AuthPrincipal, query: ListNotificationsQuery): Promise<PaginatedResult<NotificationView>> {
    const where = this.scope(principal, query.organizationId);
    const and: Prisma.NotificationWhereInput[] = [];
    if (query.unread) and.push({ readAt: null });
    if (query.cursor) {
      const c = decodeAuditCursor(query.cursor);
      and.push({ OR: [{ createdAt: { lt: c.createdAt } }, { createdAt: c.createdAt, id: { lt: c.id } }] });
    }
    const rows = await this.repository.list({ ...where, ...(and.length ? { AND: and } : {}) }, query.limit + 1);
    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    const last = items.at(-1);
    return paginated(items.map(toView), {
      type: 'cursor',
      limit: query.limit,
      nextCursor: hasMore && last ? encodeAuditCursor(last) : null,
    });
  }

  async unreadCount(principal: AuthPrincipal, organizationId?: string): Promise<{ count: number }> {
    return { count: await this.repository.count({ ...this.scope(principal, organizationId), readAt: null }) };
  }

  async markRead(principal: AuthPrincipal, id: string): Promise<void> {
    if (!(await this.repository.markRead(principal.userId, id)))
      throw new AppException('NOT_FOUND', 'The requested resource was not found.');
  }

  markAllRead(principal: AuthPrincipal, organizationId?: string): Promise<void> {
    return this.repository.markAllRead(this.scope(principal, organizationId));
  }

  async getPreferences(principal: AuthPrincipal): Promise<NotificationPreferenceView[]> {
    const rows = (await this.repository.preferences(principal.userId)).map((r) => ({
      type: r.type,
      channel: r.channel === 'IN_APP' ? ('in_app' as const) : ('email' as const),
      enabled: r.enabled,
    }));
    return NOTIFICATION_TYPES.flatMap((t) =>
      t.channels.map((channel) => ({
        type: t.key,
        channel,
        enabled: isChannelEnabled(t.key, channel, rows),
        label: t.label,
      })),
    );
  }

  async updatePreferences(
    principal: AuthPrincipal,
    body: UpdateNotificationPreferences,
  ): Promise<NotificationPreferenceView[]> {
    const unique = new Map(body.preferences.map((p) => [`${p.type}|${p.channel}`, p]));
    await this.transactions.run(async (tx) => {
      for (const p of unique.values())
        await this.repository.upsertPreference(tx, principal.userId, p.type, CHANNEL[p.channel], p.enabled);
    });
    return this.getPreferences(principal);
  }
}
