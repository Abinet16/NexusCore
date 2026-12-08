/**
 * Inbox-based base consumer (ADR-0015, docs/DATABASE.md "Consume event").
 *
 * Runs every handler of one domain that subscribes to the job's event type. Each handler executes in
 * `consumeOnce`: one transaction of the domain's Prisma client containing the `inbox_events
 * (event_id, consumer)` insert and the handler's effect, so redelivery (relay retry, BullMQ retry,
 * duplicate job) never repeats an effect. A failing handler throws → BullMQ retries the job; handlers
 * that already succeeded are skipped as duplicates on the retry.
 */
import type { IntegrationEvent } from '@nexuscore/contracts';
import { type Logger, runInConsumerSpan } from '@nexuscore/observability';
import {
  consumeOnce,
  type InboxClient,
  type InboxTransaction,
  type IntegrationEventHandler,
} from '@nexuscore/service-kit';

import type { DomainName, EventJobData } from '../queues/queues.js';

export type ConsumerOutcome = Record<string, 'processed' | 'duplicate'>;

/** Non-generic view used by the BullMQ processor. */
export interface EventJobProcessor {
  readonly domain: DomainName;
  readonly queue: string;
  readonly consumers: readonly string[];
  /** BullMQ worker concurrency for this queue. */
  readonly concurrency?: number;
  process(data: EventJobData, delivery?: { jobId?: string; attempt?: number }): Promise<ConsumerOutcome>;
}

/** Thrown for jobs that can never succeed (malformed data) — not retried. */
export class InvalidEventJobError extends Error {}

export function assertEventJobData(data: unknown): asserts data is EventJobData {
  const event = (data as Partial<EventJobData> | null)?.event as Partial<IntegrationEvent> | undefined;
  if (!event || typeof event.id !== 'string' || typeof event.type !== 'string')
    throw new InvalidEventJobError('job data does not contain an IntegrationEvent envelope');
}

export class DomainEventConsumer<TTx extends InboxTransaction> implements EventJobProcessor {
  constructor(
    readonly domain: DomainName,
    readonly queue: string,
    private readonly db: InboxClient<TTx>,
    private readonly handlers: readonly IntegrationEventHandler<TTx>[],
    private readonly logger: Logger,
    readonly concurrency?: number,
  ) {
    const names = handlers.map((h) => h.consumer);
    const duplicate = names.find((n, i) => names.indexOf(n) !== i);
    if (duplicate) throw new Error(`duplicate ${domain} consumer name "${duplicate}"`);
  }

  get consumers(): readonly string[] {
    return this.handlers.map((h) => h.consumer);
  }

  async process(data: EventJobData, delivery: { jobId?: string; attempt?: number } = {}): Promise<ConsumerOutcome> {
    assertEventJobData(data);
    const { event } = data;
    const handlers = this.handlers.filter((h) => h.eventTypes.includes(event.type));
    return runInConsumerSpan(
      {
        name: `${this.queue} process ${event.type}`,
        traceparent: data.traceparent ?? event.traceparent,
        attributes: {
          'messaging.system': 'bullmq',
          'messaging.destination.name': this.queue,
          'messaging.operation.type': 'process',
          'messaging.message.id': event.id,
          'nexuscore.event.type': event.type,
          'nexuscore.consumer.domain': this.domain,
          'nexuscore.consumer.count': handlers.length,
        },
      },
      async (span) => {
        const outcome: ConsumerOutcome = {};
        for (const handler of handlers) {
          const result = await consumeOnce(
            this.db,
            event,
            handler.consumer,
            (tx) => handler.handle(event, tx),
            handler.transactionTimeoutMs ? { timeout: handler.transactionTimeoutMs } : undefined,
          );
          outcome[handler.consumer] = result.status;
          span.setAttribute(`nexuscore.consumer.${handler.consumer}`, result.status);
          this.logger[result.status === 'duplicate' ? 'info' : 'debug'](
            {
              domain: this.domain,
              consumer: handler.consumer,
              eventId: event.id,
              eventType: event.type,
              organizationId: event.organizationId,
              jobId: delivery.jobId,
              attempt: delivery.attempt,
            },
            result.status === 'duplicate' ? 'duplicate event skipped (inbox)' : 'event consumed',
          );
        }
        if (handlers.length === 0)
          this.logger.debug({ domain: this.domain, eventId: event.id, eventType: event.type }, 'no handler for event');
        return outcome;
      },
    );
  }
}
