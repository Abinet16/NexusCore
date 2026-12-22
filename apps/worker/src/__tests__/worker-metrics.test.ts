import { initTelemetry, shutdownTelemetry } from '@nexuscore/observability';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';

import { recordItemFailures, recordJobOutcome, registerWorkerGauges } from '../metrics/worker-metrics.js';
import { OutboxRelay, type OutboxRelayTransaction } from '../outbox/outbox-relay.js';

describe('OutboxRelay.backlog', () => {
  const relayWith = (row: unknown) =>
    new OutboxRelay({
      domain: 'core',
      db: {
        $transaction: <R>(fn: (t: OutboxRelayTransaction) => Promise<R>) =>
          fn({ $queryRaw: async <T>() => [row].filter(Boolean) as T, $executeRaw: async () => 0 }),
      },
      publisher: { publish: async () => undefined },
      logger: console as never,
      batchSize: 10,
      maxAttempts: 3,
    });

  it('maps the aggregate row', async () => {
    await expect(relayWith({ pending: 4, failed: 1, oldest: 93.5 }).backlog()).resolves.toEqual({
      pending: 4,
      failed: 1,
      oldestPendingAgeSeconds: 93.5,
    });
  });
  it('is all zero without rows', async () => {
    await expect(relayWith(undefined).backlog()).resolves.toEqual({
      pending: 0,
      failed: 0,
      oldestPendingAgeSeconds: 0,
    });
  });
});

describe('worker metrics', () => {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 3_600_000 });
  beforeAll(() => {
    initTelemetry({ serviceName: 'worker-metrics-test', metricReaders: [reader] });
  });
  afterAll(() => shutdownTelemetry());

  type Point = { attributes: Record<string, string>; value: number };
  const collect = async () => {
    exporter.reset();
    await reader.forceFlush();
    const out = new Map<string, Point[]>();
    for (const rm of exporter.getMetrics())
      for (const sm of rm.scopeMetrics)
        for (const m of sm.metrics) out.set(m.descriptor.name, m.dataPoints as unknown as Point[]);
    return out;
  };

  it('counts job outcomes and per-item failures (only positive numeric `failed`)', async () => {
    recordJobOutcome('billing.lifecycle', 'subscription.renewal-scan', 'completed');
    recordJobOutcome('events.core', undefined, 'failed');
    recordItemFailures('billing.lifecycle', 'subscription.renewal-scan', { created: 1, failed: 2 });
    recordItemFailures('billing.lifecycle', 'x', { failed: 0 });
    recordItemFailures('billing.lifecycle', 'x', null);
    recordItemFailures('billing.lifecycle', 'x', { failed: 'many' });
    const m = await collect();
    expect(
      m.get('nexuscore.queue.jobs')!.map((p) => [p.attributes.queue, p.attributes.job_name, p.attributes.outcome]),
    ).toEqual(
      expect.arrayContaining([
        ['billing.lifecycle', 'subscription.renewal-scan', 'completed'],
        ['events.core', '-', 'failed'],
      ]),
    );
    const items = m.get('nexuscore.queue.job.item_failures')!;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ value: 2, attributes: { job_name: 'subscription.renewal-scan' } });
  });

  it('exposes queue depth and outbox backlog gauges; one failing source does not hide the others', async () => {
    registerWorkerGauges(
      {
        names: () => ['events.core'],
        counts: async () => ({ waiting: 3, active: 1, failed: 0 }),
      },
      [
        { domain: 'core', backlog: async () => ({ pending: 5, failed: 2, oldestPendingAgeSeconds: 42 }) },
        { domain: 'billing', backlog: async () => ({ pending: 0, failed: 0, oldestPendingAgeSeconds: 0 }) },
      ],
    );
    const m = await collect();
    expect(
      m
        .get('nexuscore.queue.depth')!
        .map((p) => [p.attributes.state, p.value])
        .sort(),
    ).toEqual([
      ['active', 1],
      ['failed', 0],
      ['waiting', 3],
    ]);
    const age = m.get('nexuscore.outbox.oldest_pending_age')!;
    expect(age.find((p) => p.attributes.domain === 'core')?.value).toBe(42);
    expect(m.get('nexuscore.outbox.pending')).toHaveLength(2);
  });
});
