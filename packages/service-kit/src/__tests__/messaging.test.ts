import { trace } from '@opentelemetry/api';
import { initTelemetry, shutdownTelemetry } from '@nexuscore/observability';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';

import { RequestContext } from '../context/request-context.js';
import { claimInboxEvent, consumeOnce, type InboxRowData, type InboxTransaction } from '../messaging/inbox.js';
import { type OutboxRowData, writeOutboxEvent } from '../messaging/outbox.js';

describe('outbox writer', () => {
  beforeAll(() =>
    initTelemetry({
      serviceName: 't',
      spanProcessors: [new SimpleSpanProcessor({ exporter: new InMemorySpanExporter() })],
    }),
  );
  afterAll(() => shutdownTelemetry());

  it('writes the full IntegrationEvent envelope with traceparent, actor and requestId', async () => {
    const rows: OutboxRowData[] = [];
    const tx = { outboxEvent: { create: async ({ data }: { data: OutboxRowData }) => rows.push(data) } };
    const event = await RequestContext.run({ requestId: 'req-12345678', userId: 'user-1' }, () =>
      trace.getTracer('t').startActiveSpan('op', async (span) => {
        const e = await writeOutboxEvent(tx, {
          source: 'core-api',
          type: 'organization.created',
          aggregateType: 'organization',
          aggregateId: 'org-1',
          organizationId: 'org-1',
          payload: { organizationId: 'org-1', seats: 3n },
        });
        span.end();
        return e;
      }),
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(row.id).toBe(event.id);
    expect(row.traceparent).toMatch(/^00-/);
    expect(row.payload).toMatchObject({
      id: row.id,
      type: 'organization.created',
      version: 1,
      source: 'core-api',
      organizationId: 'org-1',
      traceparent: row.traceparent,
      actor: { type: 'user', userId: 'user-1' },
      requestId: 'req-12345678',
      payload: { organizationId: 'org-1', seats: 3 },
    });
  });

  it('defaults to a system actor and null traceparent outside a request/span', async () => {
    const rows: OutboxRowData[] = [];
    const tx = { outboxEvent: { create: async ({ data }: { data: OutboxRowData }) => rows.push(data) } };
    await writeOutboxEvent(tx, {
      source: 'billing-service',
      type: 'x',
      aggregateType: 'a',
      aggregateId: '1',
      organizationId: null,
      payload: {},
    });
    expect(rows[0]!.traceparent).toBeNull();
    expect(rows[0]!.payload).toMatchObject({ actor: { type: 'system' } });
  });
});

describe('inbox helper', () => {
  function fakeDb() {
    const rows = new Map<string, InboxRowData>();
    const effects: string[] = [];
    const tx: InboxTransaction = {
      inboxEvent: {
        createMany: async ({ data, skipDuplicates }) => {
          let count = 0;
          for (const r of data) {
            const key = `${r.eventId}:${r.consumer}`;
            if (rows.has(key)) {
              if (!skipDuplicates) throw new Error('P2002');
              continue;
            }
            rows.set(key, r);
            count++;
          }
          return { count };
        },
      },
    };
    return { rows, effects, client: { $transaction: <R>(fn: (t: InboxTransaction) => Promise<R>) => fn(tx) }, tx };
  }

  it('claims once per (event, consumer)', async () => {
    const { tx } = fakeDb();
    const row = { eventId: 'e1', consumer: 'billing.org-provisioning', eventType: 'organization.created' };
    expect(await claimInboxEvent(tx, row)).toBe(true);
    expect(await claimInboxEvent(tx, row)).toBe(false);
    expect(await claimInboxEvent(tx, { ...row, consumer: 'other' })).toBe(true);
  });

  it('runs the effect exactly once for duplicate deliveries', async () => {
    const { client, effects } = fakeDb();
    const event = { id: 'e2', type: 'organization.created' };
    const run = () => consumeOnce(client, event, 'c', async () => effects.push('done'));
    expect(await run()).toEqual({ status: 'processed', result: 1 });
    expect(await run()).toEqual({ status: 'duplicate' });
    expect(effects).toEqual(['done']);
  });
});
