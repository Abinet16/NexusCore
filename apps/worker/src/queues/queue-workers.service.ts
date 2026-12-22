/**
 * Owns every BullMQ Worker of this process:
 *   * `outbox.<domain>`  — repeatable relay job (job scheduler, every OUTBOX_RELAY_INTERVAL_MS), concurrency 1
 *     per process; several worker replicas are safe thanks to `FOR UPDATE SKIP LOCKED`,
 *   * `events.<domain>`  — the domain's inbox-based consumer.
 * Graceful shutdown: workers close in onModuleDestroy (waits for active jobs), before producers,
 * Redis and the Prisma clients are closed in onApplicationShutdown.
 */
import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { type Logger, runUntraced } from '@nexuscore/observability';
import { InjectConfig, LOGGER } from '@nexuscore/service-kit';
import { type Job, UnrecoverableError, Worker } from 'bullmq';

import type { WorkerConfig } from '../config/worker.config.js';
import { type EventJobProcessor, InvalidEventJobError } from '../events/domain-event-consumer.js';
import { recordItemFailures, recordJobOutcome, registerWorkerGauges } from '../metrics/worker-metrics.js';
import type { OutboxRelay } from '../outbox/outbox-relay.js';
import { QueueRegistry } from './queue-registry.js';
import { bullConnection, type DomainName, OUTBOX_QUEUES, type ScheduledJob } from './queues.js';

export const DOMAIN_RUNTIMES = Symbol.for('nexuscore.worker.domain-runtimes');
export const SCHEDULED_JOBS = Symbol.for('nexuscore.worker.scheduled-jobs');

export interface DomainRuntime {
  domain: DomainName;
  relay: OutboxRelay;
  /** Event-queue consumers running with this domain's DB role (e.g. core: events.core + events.notifications). */
  consumers: EventJobProcessor[];
}

export const RELAY_SCHEDULER_ID = 'relay';

@Injectable()
export class QueueWorkersService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly workers: Worker[] = [];
  private starting: Promise<void> | undefined;

  constructor(
    @InjectConfig() private readonly config: WorkerConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(DOMAIN_RUNTIMES) private readonly runtimes: DomainRuntime[],
    private readonly queues: QueueRegistry,
    @Inject(SCHEDULED_JOBS) private readonly scheduled: ScheduledJob[],
  ) {}

  /** Not awaited by Nest: an unreachable Redis must not block the health listener from starting. */
  onApplicationBootstrap(): void {
    this.starting = this.start().catch((error: unknown) =>
      this.logger.error({ err: error }, 'failed to start queue workers'),
    );
  }

  /** Resolves once relay schedulers are registered (tests). */
  async ready(): Promise<void> {
    await this.starting;
  }

  private async start(): Promise<void> {
    this.registerMetrics();
    for (const { domain, relay, consumers } of this.runtimes) {
      // Polling itself is untraced (once per second per domain); each relayed event still gets a
      // PRODUCER span continuing its producer's trace (OutboxRelay.dispatch).
      this.workers.push(this.createWorker(OUTBOX_QUEUES[domain], 1, () => runUntraced(() => relay.relayPending())));
      for (const consumer of consumers) {
        this.workers.push(
          this.createWorker(consumer.queue, consumer.concurrency ?? this.config.EVENT_CONSUMER_CONCURRENCY, (job) =>
            consumer.process(job.data, { ...(job.id ? { jobId: job.id } : {}), attempt: job.attemptsMade + 1 }),
          ),
        );
        this.logger.info(
          { domain, eventQueue: consumer.queue, consumers: consumer.consumers },
          'domain worker started',
        );
      }
    }
    // scheduled maintenance jobs: one worker per queue, dispatching by job name
    const byQueue = new Map<string, ScheduledJob[]>();
    for (const job of this.scheduled) byQueue.set(job.queue, [...(byQueue.get(job.queue) ?? []), job]);
    for (const [queue, jobs] of byQueue) {
      this.workers.push(
        this.createWorker(queue, 1, async (job) => {
          const scheduled = jobs.find((j) => j.name === job.name);
          if (!scheduled) throw new UnrecoverableError(`no processor for ${queue}/${job.name}`);
          const result = await runUntraced(() => scheduled.run());
          recordItemFailures(queue, job.name, result);
          return result;
        }),
      );
      await Promise.all(
        jobs.map((job) =>
          this.queues
            .get(queue)
            .upsertJobScheduler(
              job.name,
              { every: job.everyMs },
              { name: job.name, opts: { removeOnComplete: true, removeOnFail: { count: 100 } } },
            ),
        ),
      );
      this.logger.info({ queue, jobs: jobs.map((j) => j.name) }, 'scheduled jobs registered');
    }
    await Promise.all(
      this.runtimes.map(({ domain }) =>
        this.queues
          .get(OUTBOX_QUEUES[domain])
          .upsertJobScheduler(
            RELAY_SCHEDULER_ID,
            { every: this.config.OUTBOX_RELAY_INTERVAL_MS },
            { name: 'relay', opts: { removeOnComplete: true, removeOnFail: { count: 100 } } },
          ),
      ),
    );
  }

  /** Queue depth + outbox backlog gauges, sampled at OTel export time. */
  private registerMetrics(): void {
    const names = [
      ...new Set([
        ...Object.values(OUTBOX_QUEUES),
        ...this.runtimes.flatMap((r) => r.consumers.map((c) => c.queue)),
        ...this.scheduled.map((s) => s.queue),
      ]),
    ];
    registerWorkerGauges(
      {
        names: () => names,
        counts: async (queue) => {
          const c = await this.queues.get(queue).getJobCounts('waiting', 'active', 'failed');
          return { waiting: c.waiting ?? 0, active: c.active ?? 0, failed: c.failed ?? 0 };
        },
      },
      this.runtimes.map((r) => ({ domain: r.domain, backlog: () => r.relay.backlog() })),
    );
  }

  private createWorker(name: string, concurrency: number, processor: (job: Job) => Promise<unknown>): Worker {
    const worker = new Worker(
      name,
      async (job: Job) => {
        try {
          return await processor(job);
        } catch (error) {
          if (error instanceof InvalidEventJobError) throw new UnrecoverableError(error.message);
          throw error;
        }
      },
      {
        connection: bullConnection(this.config.REDIS_URL, `worker:${name}`),
        prefix: this.config.QUEUE_PREFIX,
        concurrency,
      },
    );
    const scheduledNames = new Set(this.scheduled.filter((s) => s.queue === name).map((s) => s.name));
    const jobLabel = (job: Job | undefined) => (job && scheduledNames.has(job.name) ? job.name : undefined);
    worker.on('completed', (job) => recordJobOutcome(name, jobLabel(job), 'completed'));
    worker.on('failed', (job) => recordJobOutcome(name, jobLabel(job), 'failed'));
    worker.on('failed', (job, error) =>
      this.logger.warn(
        { queue: name, jobId: job?.id, jobName: job?.name, attemptsMade: job?.attemptsMade, err: error },
        'job failed',
      ),
    );
    worker.on('error', (error) => this.logger.error({ queue: name, err: error }, 'queue worker error'));
    return worker;
  }

  async onModuleDestroy(): Promise<void> {
    await this.starting;
    await Promise.allSettled(this.workers.map((worker) => worker.close()));
    this.workers.length = 0;
    this.logger.info('queue workers stopped');
  }
}
