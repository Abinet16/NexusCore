/**
 * P2-9 acceptance (docs/DEVELOPMENT-ROADMAP.md §4, Day 4) against Compose Postgres + Redis:
 *   * an event written to `core.outbox_events` (core role, same tx as the "state change") is relayed by
 *     the worker to `events.billing` and consumed ONCE by a billing-domain consumer (billing role,
 *     inbox in `billing.inbox_events`) — and vice versa (billing outbox → core consumer);
 *   * dedupe proven by double delivery: (1) the outbox row is reset to PENDING and relayed again,
 *     (2) the same envelope is enqueued again under a different job id → consumer reports `duplicate`,
 *     effect count stays 1, exactly one inbox row;
 *   * /health/live and /health/ready (core DB + billing DB + Redis) green.
 * Queues use a unique BullMQ prefix and are obliterated afterwards. Do not run a dev worker at the
 * same time (it would relay the test's outbox rows to its own queues).
 */
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { BILLING_DB, type BillingDbClient, type BillingEventHandler } from '@nexuscore/billing-service/domain';
import type { IntegrationEvent } from '@nexuscore/contracts';
import { CORE_DB, type CoreDbClient, type CoreEventHandler } from '@nexuscore/core-api/domain';
import { createLogger } from '@nexuscore/observability';
import { writeOutboxEvent } from '@nexuscore/service-kit';

import { loadWorkerConfig } from '../config/worker.config.js';
import type { ConsumerOutcome } from '../events/domain-event-consumer.js';
import { QueueRegistry } from '../queues/queue-registry.js';
import { QueueWorkersService } from '../queues/queue-workers.service.js';
import { EVENT_JOB_OPTIONS, type EventJobData, OUTBOX_QUEUES } from '../queues/queues.js';
import { WorkerModule } from '../worker.module.js';

const silent = createLogger({ service: 'worker', destination: new Writable({ write: (_c, _e, cb) => cb() }) });

/** Effects observed by the test consumers: eventId → [consumer, schema seen inside the tx][]. */
const effects = new Map<string, { consumer: string; schema: string }[]>();
const record = (event: IntegrationEvent, consumer: string, schema: string): void => {
  effects.set(event.id, [...(effects.get(event.id) ?? []), { consumer, schema }]);
};

const currentSchema = async (tx: { $queryRaw: CoreDbClient['$queryRaw'] }) =>
  (await tx.$queryRaw<{ schema: string }[]>`SELECT current_schema() AS schema`)[0]!.schema;

const BILLING_CONSUMER = 'billing.test-org-probe';
const CORE_CONSUMER = 'core.test-audit-probe';

// `organization.updated` has no production billing consumer yet (organization.created is owned by the real
// `billing.org-provisioning` saga step, covered by m1-provisioning.int.test.ts).
const billingProbe: BillingEventHandler = {
  consumer: BILLING_CONSUMER,
  eventTypes: ['organization.updated'],
  handle: async (event, tx) => record(event, BILLING_CONSUMER, await currentSchema(tx)),
};
const coreProbe: CoreEventHandler = {
  consumer: CORE_CONSUMER,
  eventTypes: ['audit.record_requested'],
  handle: async (event, tx) => record(event, CORE_CONSUMER, await currentSchema(tx)),
};

async function waitFor<T>(what: string, probe: () => Promise<T | undefined>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('worker event pipeline (integration)', () => {
  let app: NestExpressApplication;
  let base: string;
  let coreDb: CoreDbClient;
  let billingDb: BillingDbClient;
  let queues: QueueRegistry;
  const prefix = `test-${randomUUID().slice(0, 8)}`;
  const eventIds: { core: string[]; billing: string[] } = { core: [], billing: [] };

  beforeAll(async () => {
    const config = loadWorkerConfig({
      ...process.env,
      HEALTH_PORT: '0',
      HOST: '127.0.0.1',
      QUEUE_PREFIX: prefix,
      OUTBOX_RELAY_INTERVAL_MS: '200',
    });
    app = await NestFactory.create<NestExpressApplication>(
      WorkerModule.forRoot(config, silent, { extraHandlers: { core: [coreProbe], billing: [billingProbe] } }),
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    coreDb = app.get(CORE_DB);
    billingDb = app.get(BILLING_DB);
    queues = app.get(QueueRegistry);
    await app.get(QueueWorkersService).ready();
  });

  afterAll(async () => {
    if (!app) return;
    await coreDb.outboxEvent.deleteMany({ where: { id: { in: eventIds.core } } });
    await coreDb.inboxEvent.deleteMany({ where: { eventId: { in: eventIds.billing } } });
    await billingDb.outboxEvent.deleteMany({ where: { id: { in: eventIds.billing } } });
    await billingDb.inboxEvent.deleteMany({ where: { eventId: { in: eventIds.core } } });
    const names = [...Object.values(OUTBOX_QUEUES), 'events.core', 'events.billing', 'events.notifications'];
    await app.close(); // workers stop first (graceful shutdown path)
    // fresh producers (the registry was closed with the app) to remove every key under the test prefix
    const { Queue } = await import('bullmq');
    for (const name of names) {
      const q = new Queue(name, { connection: { url: process.env.REDIS_URL, maxRetriesPerRequest: null }, prefix });
      await q.obliterate({ force: true });
      await q.close();
    }
  });

  it('serves /health/live and /health/ready with both databases and Redis up', async () => {
    expect(await (await fetch(`${base}/health/live`)).json()).toEqual({ status: 'ok' });
    const res = await fetch(`${base}/health/ready`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: 'ok',
      checks: { coreDb: { status: 'up' }, billingDb: { status: 'up' }, redis: { status: 'up' } },
    });
  });

  const cases = [
    {
      name: 'core outbox → billing consumer',
      producer: 'core' as const,
      type: 'organization.updated',
      source: 'core-api' as const,
      eventQueue: 'events.billing',
      consumer: BILLING_CONSUMER,
      consumerSchema: 'billing',
    },
    {
      name: 'billing outbox → core consumer',
      producer: 'billing' as const,
      type: 'audit.record_requested',
      source: 'billing-service' as const,
      eventQueue: 'events.core',
      consumer: CORE_CONSUMER,
      consumerSchema: 'core',
    },
  ];

  /** Producer/consumer-side DB operations for one direction (each through its own domain client). */
  const sides = (producer: 'core' | 'billing') => {
    const outbox = (id: string) =>
      producer === 'core'
        ? coreDb.outboxEvent.findUnique({ where: { id } })
        : billingDb.outboxEvent.findUnique({ where: { id } });
    return {
      write: (input: Parameters<typeof writeOutboxEvent<string, Record<string, unknown>>>[1]) =>
        producer === 'core'
          ? coreDb.$transaction((tx) => writeOutboxEvent(tx, input))
          : billingDb.$transaction((tx) => writeOutboxEvent(tx, input)),
      outbox,
      resetToPending: (id: string) => {
        const args = { where: { id }, data: { status: 'PENDING' as const, availableAt: new Date() } };
        return producer === 'core' ? coreDb.outboxEvent.update(args) : billingDb.outboxEvent.update(args);
      },
      consumerInbox: (eventId: string) =>
        producer === 'core'
          ? billingDb.inboxEvent.findMany({ where: { eventId } })
          : coreDb.inboxEvent.findMany({ where: { eventId } }),
    };
  };

  it.each(cases)('$name: consumed exactly once despite double delivery', async (c) => {
    const side = sides(c.producer);
    const orgId = randomUUID();

    // 1. Producer: outbox row written inside a domain transaction (writeOutboxEvent from service-kit).
    const event = await side.write({
      source: c.source,
      type: c.type,
      aggregateType: 'organization',
      aggregateId: orgId,
      organizationId: orgId,
      payload: { organizationId: orgId, test: true },
    });
    eventIds[c.producer].push(event.id);

    // 2. Relay → queue → consumer (in the consumer domain's schema / role).
    await waitFor('first consumption', async () => (effects.get(event.id)?.length ? true : undefined));
    const row = await waitFor('outbox row DISPATCHED', async () => {
      const r = await side.outbox(event.id);
      return r?.status === 'DISPATCHED' ? r : undefined;
    });
    expect(row.attempts).toBe(1);
    expect(effects.get(event.id)).toEqual([{ consumer: c.consumer, schema: c.consumerSchema }]);

    // 3a. Redelivery via the relay: row back to PENDING → relayed again (job id = event id).
    await side.resetToPending(event.id);
    await waitFor('second relay', async () => {
      const r = await side.outbox(event.id);
      return r?.status === 'DISPATCHED' && r.attempts === 2 ? r : undefined;
    });

    // 3b. Redelivery of the same envelope as a distinct job (e.g. a replay tool / duplicate publish).
    const queue = queues.get(c.eventQueue);
    const data: EventJobData = { event, traceparent: event.traceparent, organizationId: orgId };
    const dup = await queue.add(event.type, data, { ...EVENT_JOB_OPTIONS, jobId: `${event.id}-redelivery` });
    const outcome = await waitFor('duplicate job completion', async () => {
      const job = await queue.getJob(dup.id!);
      return job && (await job.getState()) === 'completed' ? (job.returnvalue as ConsumerOutcome) : undefined;
    });
    expect(outcome).toMatchObject({ [c.consumer]: 'duplicate' }); // + the real `audit.ingest` consumer (P5)

    // 4. Exactly once: one effect, one inbox row in the consumer's schema, and the original job processed.
    await new Promise((r) => setTimeout(r, 500)); // allow any stray duplicate to surface
    expect(effects.get(event.id)).toHaveLength(1);
    const inbox = (await side.consumerInbox(event.id)).filter((r) => r.consumer === c.consumer);
    expect(inbox).toEqual([expect.objectContaining({ consumer: c.consumer, eventType: c.type })]);
    const original = await queue.getJob(event.id);
    expect(original?.returnvalue).toMatchObject({ [c.consumer]: 'processed' });
  });
});
