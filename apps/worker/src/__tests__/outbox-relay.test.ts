import { Writable } from 'node:stream';

import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { createLogger, initTelemetry, shutdownTelemetry } from '@nexuscore/observability';
import { buildOutboxRow } from '@nexuscore/service-kit';

import { OutboxRelay, type OutboxRelayTransaction, relayBackoffMs } from '../outbox/outbox-relay.js';
import type { EventPublisher } from '../queues/queue-registry.js';
import type { EventJobData } from '../queues/queues.js';

const silent = createLogger({ service: 'worker', destination: new Writable({ write: (_c, _e, cb) => cb() }) });

interface FakeRow {
  id: string;
  type: string;
  payload: unknown;
  traceparent: string | null;
  attempts: number;
}

/** Fake Prisma client: returns `rows` for the SELECT and records the UPDATE statements. */
function fakeDb(rows: FakeRow[]) {
  const updates: { sql: string; values: unknown[] }[] = [];
  const tx: OutboxRelayTransaction = {
    $queryRaw: async <T>(query: TemplateStringsArray) => {
      expect(query.join('?')).toContain('FOR UPDATE SKIP LOCKED');
      return rows.splice(0) as T;
    },
    $executeRaw: async (query: TemplateStringsArray, ...values: unknown[]) => {
      updates.push({ sql: query.join('?'), values });
      return 1;
    },
  };
  return { db: { $transaction: <R>(fn: (t: OutboxRelayTransaction) => Promise<R>) => fn(tx) }, updates };
}

function fakePublisher(fail?: (queue: string) => boolean) {
  const published: { queue: string; data: EventJobData; jobId: string }[] = [];
  const publisher: EventPublisher = {
    publish: async (queue, data, jobId) => {
      if (fail?.(queue)) throw new Error('redis unavailable');
      published.push({ queue, data, jobId });
    },
  };
  return { publisher, published };
}

function rowFor(type: string, overrides: Partial<FakeRow> = {}): FakeRow {
  const { row } = buildOutboxRow({
    source: type.startsWith('organization') ? 'core-api' : 'billing-service',
    type,
    aggregateType: 'organization',
    aggregateId: '0190c0de-0000-7000-8000-000000000001',
    organizationId: '0190c0de-0000-7000-8000-000000000001',
    payload: { hello: 'world' },
  });
  return { id: row.id, type: row.type, payload: row.payload, traceparent: row.traceparent, attempts: 0, ...overrides };
}

const relay = (db: ReturnType<typeof fakeDb>['db'], publisher: EventPublisher) =>
  new OutboxRelay({ domain: 'core', db, publisher, logger: silent, batchSize: 100, maxAttempts: 3 });

describe('OutboxRelay', () => {
  const exporter = new InMemorySpanExporter();
  beforeAll(() =>
    initTelemetry({ serviceName: 'worker-test', spanProcessors: [new SimpleSpanProcessor({ exporter })] }),
  );
  afterAll(() => shutdownTelemetry());

  it('publishes each row to the queues of EVENT_SUBSCRIPTIONS with job id = event id and marks it DISPATCHED', async () => {
    const created = rowFor('organization.created');
    const audit = rowFor('audit.record_requested');
    const { db, updates } = fakeDb([created, audit]);
    const { publisher, published } = fakePublisher();

    const result = await relay(db, publisher).relayBatch();

    expect(result).toEqual({ selected: 2, dispatched: 2, failed: 0 });
    expect(published.map((p) => [p.queue, p.jobId])).toEqual([
      ['events.billing', created.id],
      ['events.core', audit.id],
    ]);
    expect(published[0]!.data.event).toEqual(created.payload);
    expect(updates).toHaveLength(1);
    expect(updates[0]!.sql).toContain("status = 'DISPATCHED'");
    expect(updates[0]!.values).toEqual([[created.id, audit.id]]);
  });

  it('continues the producer trace: job traceparent belongs to the outbox row trace', async () => {
    exporter.reset();
    const producer = trace.getTracer('t').startSpan('producer');
    const producerCtx = producer.spanContext();
    const row = rowFor('organization.created', {
      traceparent: `00-${producerCtx.traceId}-${producerCtx.spanId}-01`,
    });
    producer.end();
    const { db } = fakeDb([row]);
    const { publisher, published } = fakePublisher();

    await relay(db, publisher).relayBatch();

    const traceparent = published[0]!.data.traceparent!;
    expect(traceparent.split('-')[1]).toBe(producerCtx.traceId);
    expect(traceparent.split('-')[2]).not.toBe(producerCtx.spanId); // parent = the relay PRODUCER span
    expect(published[0]!.data.organizationId).toBe((row.payload as { organizationId: string }).organizationId);
    const relaySpan = exporter.getFinishedSpans().find((s) => s.name === 'outbox.core publish organization.created');
    expect(relaySpan?.spanContext().traceId).toBe(producerCtx.traceId);
  });

  it('marks events without subscribers DISPATCHED without publishing', async () => {
    const { db, updates } = fakeDb([rowFor('module.activated')]);
    const { publisher, published } = fakePublisher();
    expect(await relay(db, publisher).relayBatch()).toEqual({ selected: 1, dispatched: 1, failed: 0 });
    expect(published).toHaveLength(0);
    expect(updates[0]!.sql).toContain("'DISPATCHED'");
  });

  it('on publish failure: attempts+1, exponential backoff, FAILED only after maxAttempts', async () => {
    const first = rowFor('organization.created', { attempts: 0 });
    const last = rowFor('organization.updated', { attempts: 2 });
    const { db, updates } = fakeDb([first, last]);
    const { publisher } = fakePublisher(() => true);

    expect(await relay(db, publisher).relayBatch()).toEqual({ selected: 2, dispatched: 0, failed: 2 });

    expect(updates).toHaveLength(2);
    // values: [last_error, backoffMs, terminal, id]
    expect(updates[0]!.values).toEqual(['redis unavailable', 1000, false, first.id]);
    expect(updates[1]!.values).toEqual(['redis unavailable', 4000, true, last.id]);
    expect(updates[0]!.sql).toContain("'FAILED'::outbox_status");
  });

  it('marks malformed envelopes FAILED immediately (poison)', async () => {
    const bad = rowFor('organization.created');
    bad.payload = { ...(bad.payload as object), id: 'someone-else' };
    const { db, updates } = fakeDb([bad]);
    const { publisher, published } = fakePublisher();
    expect(await relay(db, publisher).relayBatch()).toEqual({ selected: 1, dispatched: 0, failed: 1 });
    expect(published).toHaveLength(0);
    expect(updates[0]!.values[2]).toBe(true);
    expect(String(updates[0]!.values[0])).toMatch(/does not match row id/);
  });

  it('relayPending drains several batches and stops at a partial batch', async () => {
    const batches = [
      [rowFor('organization.created'), rowFor('organization.updated')],
      [rowFor('organization.deleted')],
    ];
    const tx: OutboxRelayTransaction = {
      $queryRaw: async <T>() => (batches.shift() ?? []) as T,
      $executeRaw: async () => 1,
    };
    const { publisher, published } = fakePublisher();
    const r = new OutboxRelay({
      domain: 'core',
      db: { $transaction: (fn) => fn(tx) },
      publisher,
      logger: silent,
      batchSize: 2,
      maxAttempts: 3,
    });
    expect(await r.relayPending()).toEqual({ selected: 3, dispatched: 3, failed: 0 });
    expect(published).toHaveLength(3);
  });

  it('backoff: 1 s, 2 s, 4 s … capped at 5 min', () => {
    expect([1, 2, 3, 4].map(relayBackoffMs)).toEqual([1000, 2000, 4000, 8000]);
    expect(relayBackoffMs(30)).toBe(300_000);
  });
});
