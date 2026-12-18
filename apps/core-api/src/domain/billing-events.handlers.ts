/**
 * Core consumers of billing events on `events.core` (ARCHITECTURE §7, §9):
 *   * `entitlements.mirror` — `entitlements.changed` → organizations.entitlements_version = GREATEST(current,
 *     version): durable backup of billing's post-commit `ent:ver` key (the EntitlementsClient uses
 *     max(ent:ver, mirror)); replays / reordering never move it backwards.
 *   * `audit.ingest` — `audit.record_requested` → one audit_logs row (billing never writes core tables).
 *     Minimal P7-1 slice pulled forward so billing lifecycle changes are persisted in the audit log.
 */
import {
  type AuditRecordRequestedEvent,
  type EntitlementsChangedEvent,
  type NotificationRequestedEvent,
  EVENT_TYPES,
  type IntegrationEvent,
  SYSTEM_ROLES,
} from '@nexuscore/contracts';

import { redactMetadata } from '../modules/audit-logs/domain/redact.js';
import type { CoreEventHandler } from './core-event-handler.js';

export const ENTITLEMENTS_MIRROR_CONSUMER = 'entitlements.mirror' as const;
export const AUDIT_INGEST_CONSUMER = 'audit.ingest' as const;
export const NOTIFICATION_INGEST_CONSUMER = 'notification.ingest' as const;

export const entitlementsMirrorHandler: CoreEventHandler = {
  consumer: ENTITLEMENTS_MIRROR_CONSUMER,
  eventTypes: [EVENT_TYPES.ENTITLEMENTS_CHANGED],
  async handle(event, tx) {
    const { organizationId, version } = event.payload as EntitlementsChangedEvent['payload'];
    if (event.organizationId !== organizationId || !Number.isInteger(version)) return;
    await tx.organization.updateMany({
      where: { id: organizationId, entitlementsVersion: { lt: version } },
      data: { entitlementsVersion: version },
    });
  },
};

const ACTOR_TYPES = { user: 'USER', platform_admin: 'PLATFORM_ADMIN', system: 'SYSTEM', webhook: 'WEBHOOK' } as const;
const OUTCOMES = { success: 'SUCCESS', denied: 'DENIED', failure: 'FAILURE' } as const;

export const auditIngestHandler: CoreEventHandler = {
  consumer: AUDIT_INGEST_CONSUMER,
  eventTypes: [EVENT_TYPES.AUDIT_RECORD_REQUESTED],
  async handle(event: IntegrationEvent, tx) {
    const p = event.payload as AuditRecordRequestedEvent['payload'];
    const organizationId = event.organizationId;
    if (organizationId && !(await tx.organization.findUnique({ where: { id: organizationId }, select: { id: true } })))
      return; // unknown org (FK): nothing to attach the entry to
    await tx.auditLog.create({
      data: {
        organizationId,
        actorType: ACTOR_TYPES[event.actor.type] ?? 'SYSTEM',
        actorUserId: event.actor.userId ?? null,
        action: String(p.action).slice(0, 200),
        outcome: OUTCOMES[p.outcome] ?? 'SUCCESS',
        resourceType: p.resourceType ?? null,
        resourceId: p.resourceId ?? null,
        metadata: { ...(p.metadata ?? {}), source: event.source, eventId: event.id } as object,
        ipAddress: p.ipAddress ?? null,
        userAgent: p.userAgent ?? null,
        requestId: event.requestId ?? null,
      },
    });
  },
};

/**
 * `notification.ingest` — `notification.requested` → in-app `notifications` rows (P7-1: rows only; channel
 * preferences and email delivery arrive with P7-3). Recipients are always resolved inside the event's
 * organization: `billing_contacts` = active members holding `billing.manage` (or the owner role) org-wide; explicit user ids
 * are honoured only for active members of that organization.
 */
export const notificationIngestHandler: CoreEventHandler = {
  consumer: NOTIFICATION_INGEST_CONSUMER,
  eventTypes: [EVENT_TYPES.NOTIFICATION_REQUESTED],
  async handle(event: IntegrationEvent, tx) {
    const p = event.payload as NotificationRequestedEvent['payload'];
    const organizationId = event.organizationId;
    if (!organizationId || !p?.recipients || typeof p.type !== 'string' || typeof p.title !== 'string') return;
    if (!Array.isArray(p.channels) || !p.channels.includes('in_app')) return;
    const members = await tx.membership.findMany({
      where: {
        organizationId,
        status: 'ACTIVE',
        ...(p.recipients.kind === 'users'
          ? { userId: { in: p.recipients.userIds } }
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
      select: { userId: true },
    });
    const userIds = [...new Set(members.map((m) => m.userId))];
    if (userIds.length === 0) return;
    const actionUrl = typeof p.actionUrl === 'string' && /^\/(?!\/)/.test(p.actionUrl) ? p.actionUrl.slice(0, 500) : null;
    await tx.notification.createMany({
      data: userIds.map((userId) => ({
        organizationId,
        userId,
        type: p.type.slice(0, 100),
        title: p.title.slice(0, 200),
        body: String(p.body ?? '').slice(0, 2000),
        actionUrl,
        ...(p.data ? { data: redactMetadata(p.data) as object } : {}),
      })),
    });
  },
};
