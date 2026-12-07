/**
 * Queue topology owned by the worker (ARCHITECTURE §9, ADR-0015) and the BullMQ connection factory.
 *
 *   outbox.core / outbox.billing  repeatable relay job per domain (FOR UPDATE SKIP LOCKED)
 *   events.core / events.billing  per-consumer-domain event queues (EVENT_SUBSCRIPTIONS)
 */
import { EVENT_QUEUES, type EventQueue, type IntegrationEvent } from '@nexuscore/contracts';
import type { JobTraceData } from '@nexuscore/observability';
import type { ConnectionOptions, JobsOptions } from 'bullmq';

export type DomainName = 'core' | 'billing';
export const DOMAINS: readonly DomainName[] = ['core', 'billing'];

export const OUTBOX_QUEUES = { core: 'outbox.core', billing: 'outbox.billing' } as const satisfies Record<
  DomainName,
  string
>;

/** The queue whose consumers belong to a domain (handlers run with that domain's DB role). */
export const DOMAIN_EVENT_QUEUES = {
  core: EVENT_QUEUES.CORE,
  billing: EVENT_QUEUES.BILLING,
} as const satisfies Record<DomainName, EventQueue>;

/** Data of every job on an `events.*` queue: the producer's envelope + trace metadata (ARCHITECTURE §9). */
export interface EventJobData extends JobTraceData {
  event: IntegrationEvent;
}

/** Consumer job options: 5 attempts with exponential backoff (ARCHITECTURE §9). */
export const EVENT_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2_000 },
  removeOnComplete: { age: 24 * 3600, count: 10_000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

/** BullMQ needs `maxRetriesPerRequest: null` (blocking commands) — separate from service-kit's Redis client. */
export function bullConnection(url: string, connectionName: string): ConnectionOptions {
  return { url, connectionName, maxRetriesPerRequest: null, enableOfflineQueue: true };
}
