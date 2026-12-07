/**
 * Transactional outbox writer (ADR-0010, ADR-0015).
 *
 * Call inside the same Prisma interactive transaction as the state change:
 *   await prisma.$transaction(async (tx) => {
 *     const org = await tx.organization.create(...);
 *     await writeOutboxEvent(tx, { source: 'core-api', type: 'organization.created', ... });
 *   });
 *
 * Row conventions (consumed by the worker relays, P2-9):
 *   * `id` = event id (UUIDv7 generated here so the envelope can carry it) — inbox dedupe key,
 *   * `payload` = the complete `IntegrationEvent` envelope (relay publishes it verbatim),
 *   * `traceparent` = active W3C trace context (also inside the envelope),
 *   * `organization_id`, `type`, `aggregate_*` duplicated as columns for querying/ops.
 *
 * Structural typing keeps service-kit independent of the generated clients: both db-core and db-billing
 * `tx.outboxEvent` satisfy {@link OutboxTransaction}.
 */
import type { IntegrationEvent, ServiceName } from '@nexuscore/contracts';
import { currentTraceparent } from '@nexuscore/observability';

import { RequestContext } from '../context/request-context.js';
import { toJsonSafe } from '../http/serialization.js';
import { uuidv7 } from '../util/ids.js';

export interface OutboxRowData {
  id: string;
  type: string;
  aggregateType: string;
  aggregateId: string;
  organizationId: string | null;
  payload: object;
  traceparent: string | null;
  availableAt?: Date;
}

export interface OutboxTransaction {
  outboxEvent: { create(args: { data: OutboxRowData }): Promise<unknown> };
}

export interface OutboxEventInput<TType extends string, TPayload> {
  source: ServiceName;
  type: TType;
  aggregateType: string;
  aggregateId: string;
  organizationId: string | null;
  payload: TPayload;
  actor?: IntegrationEvent['actor'];
  /** Delay relay until this time (scheduled events). */
  availableAt?: Date;
  occurredAt?: Date;
}

/** Builds the envelope + row (pure; exported for tests and for the worker's own events). */
export function buildOutboxRow<TType extends string, TPayload>(
  input: OutboxEventInput<TType, TPayload>,
): { row: OutboxRowData; event: IntegrationEvent<TType, TPayload> } {
  const id = uuidv7();
  const traceparent = currentTraceparent();
  const ctx = RequestContext.get();
  const event: IntegrationEvent<TType, TPayload> = {
    id,
    type: input.type,
    version: 1,
    source: input.source,
    organizationId: input.organizationId,
    occurredAt: (input.occurredAt ?? new Date()).toISOString(),
    traceparent,
    actor: input.actor ?? (ctx?.userId ? { type: 'user', userId: ctx.userId } : { type: 'system' }),
    ...(ctx?.requestId ? { requestId: ctx.requestId } : {}),
    payload: input.payload,
  };
  const row: OutboxRowData = {
    id,
    type: input.type,
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    organizationId: input.organizationId,
    payload: toJsonSafe(event) as object,
    traceparent,
    ...(input.availableAt ? { availableAt: input.availableAt } : {}),
  };
  return { row, event };
}

export async function writeOutboxEvent<TType extends string, TPayload>(
  tx: OutboxTransaction,
  input: OutboxEventInput<TType, TPayload>,
): Promise<IntegrationEvent<TType, TPayload>> {
  const { row, event } = buildOutboxRow(input);
  await tx.outboxEvent.create({ data: row });
  return event;
}
