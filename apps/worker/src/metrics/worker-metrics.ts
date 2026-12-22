/**
 * Worker metrics (docs/OPERATIONS.md §6): queue depth and outbox backlog gauges (read lazily at each OTel export,
 * i.e. every 15 s, never on the job path) and job outcome counters. The label is `job_name`, never `job`: the collector's Prometheus
 * exporter adds its own `job` label (= service name) and DROPS any metric carrying a second one.
 */
import { createCounter, observableGauge } from '@nexuscore/observability';

import type { OutboxBacklog } from '../outbox/outbox-relay.js';
import type { DomainName } from '../queues/queues.js';

/** BullMQ states reported per queue. `delayed` is excluded: job schedulers always keep one delayed job. */
export const QUEUE_DEPTH_STATES = ['waiting', 'active', 'failed'] as const;
export type QueueDepthState = (typeof QUEUE_DEPTH_STATES)[number];

export interface QueueDepthSource {
  names(): readonly string[];
  counts(queue: string): Promise<Record<QueueDepthState, number>>;
}
export interface OutboxBacklogSource {
  domain: DomainName;
  backlog(): Promise<OutboxBacklog>;
}

const jobs = createCounter('nexuscore.queue.jobs', 'BullMQ job attempts by outcome (completed | failed)', '{job}');
const itemFailures = createCounter(
  'nexuscore.queue.job.item_failures',
  'Per-item failures reported inside a scheduled scan result (e.g. renewal-scan `failed`)',
  '{item}',
);

/** Scheduled-job names are bounded config; event-job names (event types) are collapsed so labels stay small. */
export function recordJobOutcome(queue: string, job: string | undefined, outcome: 'completed' | 'failed'): void {
  jobs.add(1, { queue, job_name: job ?? '-', outcome });
}

/** A scan result `{ failed: n }` with n > 0 means the job "succeeded" but some items did not (renewals, collection). */
export function recordItemFailures(queue: string, job: string, result: unknown): void {
  const failed = (result as { failed?: unknown } | null | undefined)?.failed;
  if (typeof failed === 'number' && Number.isFinite(failed) && failed > 0)
    itemFailures.add(failed, { queue, job_name: job });
}

export function registerWorkerGauges(queues: QueueDepthSource, outboxes: readonly OutboxBacklogSource[]): void {
  observableGauge(
    'nexuscore.queue.depth',
    { description: 'BullMQ jobs per queue and state', unit: '{job}' },
    async (observe) => {
      await Promise.all(
        queues.names().map(async (queue) => {
          const counts = await queues.counts(queue);
          for (const state of QUEUE_DEPTH_STATES) observe(counts[state] ?? 0, { queue, state });
        }),
      );
    },
  );
  // The three outbox gauges are collected back to back: share one query per domain per export cycle.
  const SHARE_MS = 5_000;
  const cached = new Map<DomainName, { at: number; value: Promise<OutboxBacklog> }>();
  const backlogOf = (o: OutboxBacklogSource): Promise<OutboxBacklog> => {
    const hit = cached.get(o.domain);
    if (hit && Date.now() - hit.at < SHARE_MS) return hit.value;
    const value = o.backlog();
    cached.set(o.domain, { at: Date.now(), value });
    value.catch(() => cached.delete(o.domain));
    return value;
  };
  const forEachOutbox = async (observe: (b: OutboxBacklog, domain: DomainName) => void) => {
    await Promise.all(outboxes.map(async (o) => observe(await backlogOf(o), o.domain)));
  };
  observableGauge(
    'nexuscore.outbox.pending',
    { description: 'Outbox rows waiting for relay', unit: '{event}' },
    (observe) => forEachOutbox((b, domain) => observe(b.pending, { domain })),
  );
  observableGauge(
    'nexuscore.outbox.failed',
    { description: 'Outbox rows that exhausted relay attempts', unit: '{event}' },
    (observe) => forEachOutbox((b, domain) => observe(b.failed, { domain })),
  );
  observableGauge(
    'nexuscore.outbox.oldest_pending_age',
    { description: 'Age of the oldest PENDING outbox row', unit: 's' },
    (observe) => forEachOutbox((b, domain) => observe(b.oldestPendingAgeSeconds, { domain })),
  );
}
