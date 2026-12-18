/**
 * Core-domain consumer `notification.ingest` (P7-1/P7-3) on `events.core`. For each event that maps to a
 * notification (see domain/event-mapping.ts) it resolves the recipients, applies each user's channel
 * preferences and, per recipient, writes in one transaction:
 *   * one `notifications` row (archived when the user turned in-app off, so deliveries have a parent),
 *   * one `notification_deliveries` row per requested channel: in_app SENT, email PENDING (+ a
 *     `notification.email_requested` outbox event → worker `notification.deliver-email`), disabled → SKIPPED.
 * Redelivery of an event is dropped by the inbox (`consumeOnce`); deliveries are unique per (notification, channel).
 */
import {
  EMAIL_TEMPLATES,
  type IntegrationEvent,
  type NotificationChannelKey,
  SYSTEM_ROLES,
} from '@nexuscore/contracts';
import type { Prisma } from '@nexuscore/db-core';

import type { CoreEventHandler } from '../../../domain/core-event-handler.js';
import { redactMetadata } from '../../audit-logs/domain/redact.js';
import { enqueueEmail } from '../application/email-requests.js';
import { mapEventToNotification, NOTIFYING_EVENT_TYPES, type NotificationRecipients } from '../domain/event-mapping.js';
import { isChannelEnabled, type PreferenceRow, supportsChannel } from '../domain/preferences.js';

export const NOTIFICATION_INGEST_CONSUMER = 'notification.ingest' as const;

const CHANNEL_ENUM = { in_app: 'IN_APP', email: 'EMAIL' } as const;

async function resolveRecipients(
  tx: Prisma.TransactionClient,
  organizationId: string,
  recipients: NotificationRecipients,
): Promise<{ id: string; email: string }[]> {
  if (recipients.kind === 'emails') {
    if (recipients.emails.length === 0) return [];
    return tx.user.findMany({
      where: { email: { in: recipients.emails }, disabledAt: null },
      select: { id: true, email: true },
    });
  }
  if (recipients.kind === 'users' && !recipients.activeMembersOnly) {
    return tx.user.findMany({ where: { id: { in: recipients.userIds } }, select: { id: true, email: true } });
  }
  const members = await tx.membership.findMany({
    where: {
      organizationId,
      status: 'ACTIVE',
      ...(recipients.kind === 'users'
        ? { userId: { in: recipients.userIds } }
        : {
            roles: {
              some: {
                scopeType: 'organization',
                // `owner` resolves to all permissions at runtime (no stored grants)
                OR: [
                  { role: { isSystem: true, key: SYSTEM_ROLES.OWNER } },
                  { role: { permissions: { some: { permission: { key: 'billing.manage' } } } } },
                ],
              },
            },
          }),
    },
    select: { user: { select: { id: true, email: true } } },
  });
  return [...new Map(members.map((m) => [m.user.id, m.user])).values()];
}

export function createNotificationIngestHandler(options: { appUrl?: string } = {}): CoreEventHandler {
  const appUrl = (options.appUrl ?? 'http://localhost:3000').replace(/\/+$/, '');
  return {
    consumer: NOTIFICATION_INGEST_CONSUMER,
    eventTypes: NOTIFYING_EVENT_TYPES,
    async handle(event: IntegrationEvent, tx) {
      const organizationId = event.organizationId;
      if (!organizationId) return;
      const org = await tx.organization.findUnique({ where: { id: organizationId }, select: { name: true } });
      if (!org) return; // unknown org (FK): nothing to attach the notification to
      const draft = mapEventToNotification(event, { organizationName: org.name });
      if (!draft) return;

      const users = await resolveRecipients(tx, organizationId, draft.recipients);
      if (users.length === 0) return;
      const prefRows = await tx.notificationPreference.findMany({
        where: { userId: { in: users.map((u) => u.id) }, type: { in: [draft.type, '*'] } },
      });
      const channels = draft.channels.filter((c) => supportsChannel(draft.type, c));

      for (const user of users) {
        const prefs: PreferenceRow[] = prefRows
          .filter((r) => r.userId === user.id)
          .map((r) => ({
            type: r.type,
            channel: r.channel === 'IN_APP' ? 'in_app' : 'email',
            enabled: r.enabled,
          }));
        const decisions = channels.map((channel) => ({
          channel,
          enabled: isChannelEnabled(draft.type, channel, prefs),
        }));
        if (!decisions.some((d) => d.enabled)) continue;
        const inAppOn = decisions.some((d) => d.channel === 'in_app' && d.enabled);

        const notification = await tx.notification.create({
          data: {
            organizationId,
            userId: user.id,
            type: draft.type,
            title: draft.title,
            body: draft.body,
            actionUrl: draft.actionUrl,
            ...(draft.data ? { data: redactMetadata(draft.data) as object } : {}),
            ...(inAppOn ? {} : { archivedAt: new Date() }),
          },
          select: { id: true },
        });
        for (const { channel, enabled } of decisions) {
          const delivery = await tx.notificationDelivery.create({
            data: {
              notificationId: notification.id,
              channel: CHANNEL_ENUM[channel as NotificationChannelKey],
              status: !enabled ? 'SKIPPED' : channel === 'in_app' ? 'SENT' : 'PENDING',
              ...(enabled && channel === 'in_app' ? { sentAt: new Date() } : {}),
            },
            select: { id: true },
          });
          if (enabled && channel === 'email') {
            await enqueueEmail(
              tx,
              {
                to: user.email,
                template: EMAIL_TEMPLATES.NOTIFICATION,
                data: {
                  title: draft.title,
                  body: draft.body,
                  ...(draft.actionUrl ? { url: `${appUrl}${draft.actionUrl}` } : {}),
                },
                deliveryId: delivery.id,
              },
              { aggregate: { type: 'notification', id: notification.id }, organizationId },
            );
          }
        }
      }
    },
  };
}
