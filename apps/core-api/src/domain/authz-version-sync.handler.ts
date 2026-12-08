/**
 * Core consumer `authorization.publish-version` on `events.core` (AUTHORIZATION §7): durable backup of the
 * post-commit `SET authz:ver:{orgId}` done by core-api. Re-publishes the org's CURRENT `authz_version` from
 * the database (never the event's possibly older value), so replays and reordering are harmless.
 */
import { type AuthorizationChangedEvent, EVENT_TYPES, REDIS_KEYS } from '@nexuscore/contracts';
import type { Redis } from '@nexuscore/service-kit';

import type { CoreEventHandler } from './core-event-handler.js';

export const AUTHZ_VERSION_SYNC_CONSUMER = 'authorization.publish-version' as const;

export function createAuthzVersionSyncHandler(redis: Pick<Redis, 'set'>): CoreEventHandler {
  return {
    consumer: AUTHZ_VERSION_SYNC_CONSUMER,
    eventTypes: [EVENT_TYPES.AUTHORIZATION_CHANGED],
    async handle(event, tx) {
      const { organizationId } = event.payload as AuthorizationChangedEvent['payload'];
      const org = await tx.organization.findUnique({ where: { id: organizationId }, select: { authzVersion: true } });
      if (org) await redis.set(REDIS_KEYS.authzVersion(organizationId), String(org.authzVersion));
    },
  };
}
