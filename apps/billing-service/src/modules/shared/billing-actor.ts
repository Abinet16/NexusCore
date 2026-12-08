/**
 * Who caused a billing change, and the audit requests billing sends to core (BILLING §9): billing never
 * writes `audit_logs` itself — it emits `audit.record_requested` through its outbox in the same transaction
 * as the change; core's `audit.ingest` consumer persists it.
 */
import { type AuditRecordRequestedEvent, EVENT_TYPES, type IntegrationEvent } from '@nexuscore/contracts';
import { type OutboxTransaction, writeOutboxEvent } from '@nexuscore/service-kit';

export type BillingActor =
  { type: 'user'; userId: string } | { type: 'platform_admin'; userId: string } | { type: 'system' };

export const SYSTEM_ACTOR: BillingActor = { type: 'system' };

/** `subscription_events.actor_type` (Prisma enum). */
export const actorTypeOf = (actor: BillingActor): 'USER' | 'PLATFORM_ADMIN' | 'SYSTEM' =>
  actor.type === 'user' ? 'USER' : actor.type === 'platform_admin' ? 'PLATFORM_ADMIN' : 'SYSTEM';

export const actorUserIdOf = (actor: BillingActor): string | null => (actor.type === 'system' ? null : actor.userId);

/** Integration-event envelope actor. */
export const eventActorOf = (actor: BillingActor): IntegrationEvent['actor'] =>
  actor.type === 'system' ? { type: 'system' } : { type: actor.type, userId: actor.userId };

export interface AuditRequest {
  organizationId: string | null;
  actor: BillingActor;
  action: string;
  resourceType: string;
  resourceId: string;
  metadata?: Record<string, unknown>;
  outcome?: AuditRecordRequestedEvent['payload']['outcome'];
}

export async function requestAudit(tx: OutboxTransaction, input: AuditRequest): Promise<void> {
  await writeOutboxEvent<AuditRecordRequestedEvent['type'], AuditRecordRequestedEvent['payload']>(tx, {
    source: 'billing-service',
    type: EVENT_TYPES.AUDIT_RECORD_REQUESTED,
    aggregateType: input.resourceType,
    aggregateId: input.resourceId,
    organizationId: input.organizationId,
    actor: eventActorOf(input.actor),
    payload: {
      action: input.action,
      outcome: input.outcome ?? 'success',
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      metadata: input.metadata ?? {},
    },
  });
}
