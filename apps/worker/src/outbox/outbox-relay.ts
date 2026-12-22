/**
 * Outbox relay for one domain schema (ADR-0010, ADR-0015, docs/DATABASE.md §outbox_events).
 *
 * One batch = one transaction of the domain's own Prisma client (its DB role):
 *   1. lock due PENDING rows with `FOR UPDATE SKIP LOCKED` (parallel relays never pick the same row),
 *   2. publish each row's envelope (`payload` = the full IntegrationEvent, row id = event id) to every
 *      consumer queue in `EVENT_SUBSCRIPTIONS` — job id = event id, trace context continued from the
 *      row's `traceparent` (producer span → relay PRODUCER span → job data),
 *   3. mark published rows DISPATCHED; failed rows get attempts+1, `last_error` and an exponential
 *      `available_at` backoff, and become FAILED after `maxAttempts` (malformed rows: immediately).
 * Delivery is at-least-once (a crash between publish and commit re-publishes); consumers dedupe via the inbox.
 */
import { SpanKind } from '@opentelemetry/api';
import { EVENT_SUBSCRIPTIONS, type EventType, type IntegrationEvent } from '@nexuscore/contracts';
import { type Logger, runInConsumerSpan, withJobTrace } from '@nexuscore/observability';

import type { EventPublisher } from '../queues/queue-registry.js';
import type { DomainName, EventJobData } from '../queues/queues.js';

/** Structural view of a Prisma client: both db-core's and db-billing's clients satisfy it. */
export interface OutboxRelayTransaction {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
}
export interface OutboxRelayClient {
  $transaction<R>(
    fn: (tx: OutboxRelayTransaction) => Promise<R>,
    options?: { maxWait?: number; timeout?: number },
  ): Promise<R>;
}

interface OutboxRow {
  id: string;
  type: string;
  payload: unknown;
  traceparent: string | null;
  attempts: number;
}

export interface OutboxBacklog {
  pending: number;
  failed: number;
  /** Age of the oldest PENDING row (0 when none) — includes rows in retry backoff. */
  oldestPendingAgeSeconds: number;
}

export interface RelayBatchResult {
  selected: number;
  dispatched: number;
  failed: number;
}

export interface OutboxRelayOptions {
  domain: DomainName;
  db: OutboxRelayClient;
  publisher: EventPublisher;
  logger: Logger;
  batchSize: number;
  maxAttempts: number;
  /** Max batches per relay run (bounds one job's duration under backlog). */
  maxBatchesPerRun?: number;
}

/** Row is unusable (bad envelope) — retrying cannot help. */
class PoisonEventError extends Error {}

const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 5 * 60_000;

/** Exponential backoff for the n-th failed attempt (1-based): 1 s, 2 s, 4 s … capped at 5 min. */
export const relayBackoffMs = (attempt: number): number =>
  Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1), BACKOFF_MAX_MS);

/** Validates the stored envelope against its row (`payload.id` must equal the row id — ADR-0015). */
export function parseOutboxEnvelope(row: Pick<OutboxRow, 'id' | 'type' | 'payload'>): IntegrationEvent {
  const event = row.payload as Partial<IntegrationEvent> | null;
  if (!event || typeof event !== 'object' || Array.isArray(event))
    throw new PoisonEventError('payload is not an IntegrationEvent envelope');
  if (event.id !== row.id) throw new PoisonEventError(`envelope id ${String(event.id)} does not match row id`);
  if (event.type !== row.type)
    throw new PoisonEventError(`envelope type ${String(event.type)} does not match row type`);
  if (typeof event.source !== 'string' || typeof event.occurredAt !== 'string')
    throw new PoisonEventError('envelope is missing source/occurredAt');
  return event as IntegrationEvent;
}

export const subscribedQueues = (type: string): readonly string[] => EVENT_SUBSCRIPTIONS[type as EventType] ?? [];

export class OutboxRelay {
  private readonly maxBatchesPerRun: number;

  constructor(private readonly options: OutboxRelayOptions) {
    this.maxBatchesPerRun = options.maxBatchesPerRun ?? 10;
  }

  get domain(): DomainName {
    return this.options.domain;
  }

  /** Cheap monitoring read (index on status, available_at): backlog size and the age of the oldest unrelayed row. */
  async backlog(): Promise<OutboxBacklog> {
    const [row] = await this.options.db.$transaction(
      (tx) =>
        tx.$queryRaw<{ pending: number; failed: number; oldest: number }[]>`
        SELECT (count(*) FILTER (WHERE status = 'PENDING'))::int AS pending,
               (count(*) FILTER (WHERE status = 'FAILED'))::int AS failed,
               COALESCE(EXTRACT(EPOCH FROM now() - min(created_at) FILTER (WHERE status = 'PENDING')), 0)::float8 AS oldest
        FROM outbox_events
        WHERE status IN ('PENDING', 'FAILED')`,
    );
    return { pending: row?.pending ?? 0, failed: row?.failed ?? 0, oldestPendingAgeSeconds: row?.oldest ?? 0 };
  }

  /** Drains due rows (up to `maxBatchesPerRun` batches). */
  async relayPending(): Promise<RelayBatchResult> {
    const total: RelayBatchResult = { selected: 0, dispatched: 0, failed: 0 };
    for (let i = 0; i < this.maxBatchesPerRun; i++) {
      const batch = await this.relayBatch();
      total.selected += batch.selected;
      total.dispatched += batch.dispatched;
      total.failed += batch.failed;
      if (batch.selected < this.options.batchSize) break;
    }
    return total;
  }

  async relayBatch(): Promise<RelayBatchResult> {
    const { db, batchSize, maxAttempts, logger, domain } = this.options;
    return db.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<OutboxRow[]>`
          SELECT id::text AS id, type, payload, traceparent, attempts
          FROM outbox_events
          WHERE status = 'PENDING' AND available_at <= now()
          ORDER BY available_at, id
          LIMIT ${batchSize}::int
          FOR UPDATE SKIP LOCKED`;
        if (rows.length === 0) return { selected: 0, dispatched: 0, failed: 0 };

        const outcomes = await Promise.allSettled(rows.map((row) => this.dispatch(row)));
        const dispatched: string[] = [];
        let failed = 0;
        for (const [i, outcome] of outcomes.entries()) {
          const row = rows[i]!;
          if (outcome.status === 'fulfilled') {
            dispatched.push(row.id);
            continue;
          }
          failed++;
          const error = outcome.reason as unknown;
          const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
          const attempt = row.attempts + 1;
          const terminal = error instanceof PoisonEventError || attempt >= maxAttempts;
          await tx.$executeRaw`
            UPDATE outbox_events
            SET attempts = attempts + 1,
                last_error = ${message},
                available_at = now() + (${relayBackoffMs(attempt)}::int * interval '1 millisecond'),
                status = CASE WHEN ${terminal}::boolean THEN 'FAILED'::outbox_status ELSE 'PENDING'::outbox_status END
            WHERE id = ${row.id}::uuid`;
          logger[terminal ? 'error' : 'warn'](
            { domain, eventId: row.id, eventType: row.type, attempt, terminal, err: error },
            terminal ? 'outbox event FAILED (no further relay attempts)' : 'outbox event publish failed; will retry',
          );
        }
        if (dispatched.length > 0) {
          await tx.$executeRaw`
            UPDATE outbox_events
            SET status = 'DISPATCHED', dispatched_at = now(), attempts = attempts + 1, last_error = NULL
            WHERE id = ANY(${dispatched}::uuid[])`;
        }
        logger.debug({ domain, selected: rows.length, dispatched: dispatched.length, failed }, 'outbox batch relayed');
        return { selected: rows.length, dispatched: dispatched.length, failed };
      },
      { maxWait: 5_000, timeout: 30_000 },
    );
  }

  private async dispatch(row: OutboxRow): Promise<void> {
    const event = parseOutboxEnvelope(row);
    const queues = subscribedQueues(event.type);
    if (queues.length === 0) return; // no cross-domain subscribers: nothing to relay
    await runInConsumerSpan(
      {
        name: `outbox.${this.options.domain} publish ${event.type}`,
        kind: SpanKind.PRODUCER,
        traceparent: row.traceparent ?? event.traceparent,
        attributes: {
          'messaging.system': 'bullmq',
          'messaging.operation.type': 'publish',
          'messaging.message.id': event.id,
          'nexuscore.event.type': event.type,
          'nexuscore.event.source': event.source,
          'nexuscore.outbox.domain': this.options.domain,
        },
      },
      async () => {
        // traceparent = this PRODUCER span, so the consumer span continues the same trace.
        const data: EventJobData = withJobTrace(
          { event },
          {
            organizationId: event.organizationId,
            ...(event.requestId ? { requestId: event.requestId } : {}),
          },
        );
        await Promise.all(queues.map((queue) => this.options.publisher.publish(queue, data, event.id)));
      },
    );
  }
}
