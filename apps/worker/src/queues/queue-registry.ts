import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { InjectConfig } from '@nexuscore/service-kit';
import { Queue } from 'bullmq';

import type { WorkerConfig } from '../config/worker.config.js';
import { bullConnection, EVENT_JOB_OPTIONS, type EventJobData } from './queues.js';

/** Publishes jobs to an event queue (the outbox relay's only dependency on BullMQ). */
export interface EventPublisher {
  publish(queue: string, data: EventJobData, jobId: string): Promise<void>;
}

/** Lazily created BullMQ producers, closed after the consumers stopped (onApplicationShutdown). */
@Injectable()
export class QueueRegistry implements EventPublisher, OnApplicationShutdown {
  private readonly queues = new Map<string, Queue>();

  constructor(@InjectConfig() private readonly config: WorkerConfig) {}

  get(name: string): Queue {
    let queue = this.queues.get(name);
    if (!queue) {
      queue = new Queue(name, {
        connection: bullConnection(this.config.REDIS_URL, `worker:${name}:producer`),
        prefix: this.config.QUEUE_PREFIX,
      });
      this.queues.set(name, queue);
    }
    return queue;
  }

  /** Deterministic job id (= event id) — a re-relayed row is not enqueued twice while the job is retained. */
  async publish(queue: string, data: EventJobData, jobId: string): Promise<void> {
    await this.get(queue).add(data.event.type, data, { ...EVENT_JOB_OPTIONS, jobId });
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled([...this.queues.values()].map((q) => q.close()));
    this.queues.clear();
  }
}
