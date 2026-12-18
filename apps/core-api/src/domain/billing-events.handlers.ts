/**
 * Core consumers of billing events on `events.core` (ARCHITECTURE §7, §9):
 *   * `entitlements.mirror` — `entitlements.changed` → organizations.entitlements_version = GREATEST(current,
 *     version): durable backup of billing's post-commit `ent:ver` key (the EntitlementsClient uses
 *     max(ent:ver, mirror)); replays / reordering never move it backwards.
 *   * `notification.ingest` — see modules/notifications/events/notification-ingest.handler.ts (P7-3).
 *   * `audit.ingest` — `audit.record_requested` → one audit_logs row (billing never writes core tables).
 *     Minimal P7-1 slice pulled forward so billing lifecycle changes are persisted in the audit log.
 */
import {
  type AuditRecordRequestedEvent,
  type EntitlementsChangedEvent,
  EVENT_TYPES,
  type IntegrationEvent,
} from '@nexuscore/contracts';

import { createNotificationIngestHandler } from '../modules/notifications/events/notification-ingest.handler.js';
import type { CoreEventHandler } from './core-event-handler.js';

export const ENTITLEMENTS_MIRROR_CONSUMER = 'entitlements.mirror' as const;
export const AUDIT_INGEST_CONSUMER = 'audit.ingest' as const;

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

export {
  NOTIFICATION_INGEST_CONSUMER,
  createNotificationIngestHandler,
} from '../modules/notifications/events/notification-ingest.handler.js';

/** Default instance (links resolved against http://localhost:3000); the worker builds its own with APP_URL. */
export const notificationIngestHandler = createNotificationIngestHandler();
