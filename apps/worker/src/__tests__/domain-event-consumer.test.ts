import { Writable } from 'node:stream';

import type { IntegrationEvent } from '@nexuscore/contracts';
import { createLogger } from '@nexuscore/observability';
import type { InboxRowData, IntegrationEventHandler } from '@nexuscore/service-kit';

import { DomainEventConsumer, InvalidEventJobError } from '../events/domain-event-consumer.js';

const silent = createLogger({ service: 'worker', destination: new Writable({ write: (_c, _e, cb) => cb() }) });

interface FakeTx {
  inboxEvent: { createMany(args: { data: InboxRowData[]; skipDuplicates?: boolean }): Promise<{ count: number }> };
  effects: string[];
}

/** In-memory inbox with transactional effects (rolled back when the callback throws). */
function fakeDb() {
  const inbox = new Set<string>();
  const committed: string[] = [];
  return {
    inbox,
    committed,
    async $transaction<R>(fn: (tx: FakeTx) => Promise<R>): Promise<R> {
      const staged = new Set<string>();
      const tx: FakeTx = {
        effects: [],
        inboxEvent: {
          createMany: async ({ data }) => {
            const key = `${data[0]!.eventId}|${data[0]!.consumer}`;
            if (inbox.has(key) || staged.has(key)) return { count: 0 };
            staged.add(key);
            return { count: 1 };
          },
        },
      };
      const result = await fn(tx);
      staged.forEach((k) => inbox.add(k));
      committed.push(...tx.effects);
      return result;
    },
  };
}

const event = (type: string): IntegrationEvent => ({
  id: '0190c0de-0000-7000-8000-00000000000a',
  type,
  version: 1,
  source: 'core-api',
  organizationId: null,
  occurredAt: new Date().toISOString(),
  traceparent: null,
  actor: { type: 'system' },
  payload: {},
});

const handler = (consumer: string, types: string[], fail = false): IntegrationEventHandler<FakeTx> => ({
  consumer,
  eventTypes: types,
  handle: async (e, tx) => {
    if (fail) throw new Error('boom');
    tx.effects.push(`${consumer}:${e.id}`);
  },
});

describe('DomainEventConsumer (inbox dedupe)', () => {
  it('applies each matching handler once; a redelivery is a duplicate', async () => {
    const db = fakeDb();
    const consumer = new DomainEventConsumer(
      'billing',
      'events.billing',
      db,
      [handler('billing.a', ['organization.created']), handler('billing.other', ['organization.deleted'])],
      silent,
    );
    const data = { event: event('organization.created'), traceparent: null };

    expect(await consumer.process(data)).toEqual({ 'billing.a': 'processed' });
    expect(await consumer.process(data)).toEqual({ 'billing.a': 'duplicate' });
    expect(db.committed).toEqual([`billing.a:${data.event.id}`]);
  });

  it('a failing handler rolls back only its own inbox row; the retry re-runs it but skips the others', async () => {
    const db = fakeDb();
    let failing = true;
    const flaky: IntegrationEventHandler<FakeTx> = {
      consumer: 'core.flaky',
      eventTypes: ['audit.record_requested'],
      handle: async (e, tx) => {
        if (failing) throw new Error('transient');
        tx.effects.push(`core.flaky:${e.id}`);
      },
    };
    const consumer = new DomainEventConsumer(
      'core',
      'events.core',
      db,
      [handler('core.ok', ['audit.record_requested']), flaky],
      silent,
    );
    const data = { event: event('audit.record_requested'), traceparent: null };

    await expect(consumer.process(data)).rejects.toThrow('transient');
    failing = false;
    expect(await consumer.process(data)).toEqual({ 'core.ok': 'duplicate', 'core.flaky': 'processed' });
    expect(db.committed).toEqual([`core.ok:${data.event.id}`, `core.flaky:${data.event.id}`]);
  });

  it('rejects malformed job data as unrecoverable', async () => {
    const consumer = new DomainEventConsumer('core', 'events.core', fakeDb(), [], silent);
    await expect(consumer.process({ traceparent: null } as never)).rejects.toBeInstanceOf(InvalidEventJobError);
  });

  it('refuses duplicate consumer names within a domain', () => {
    expect(
      () => new DomainEventConsumer('core', 'events.core', fakeDb(), [handler('x', []), handler('x', [])], silent),
    ).toThrow(/duplicate core consumer name "x"/);
  });
});
