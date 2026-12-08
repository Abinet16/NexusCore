/**
 * Queue topology owned by the worker (ARCHITECTURE §9, ADR-0015) and the BullMQ connection factory.
 *
 *   outbox.core / outbox.billing  repeatable relay job per domain (FOR UPDATE SKIP LOCKED)
 *   events.core / events.billing  per-consumer-domain event queues (EVENT_SUBSCRIPTIONS)
 *   events.notifications          core-domain delivery consumers (email, P3-2)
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

/** Periodic tenancy maintenance (ARCHITECTURE §9): invitation.expire-scan, … */
export const TENANCY_QUEUE = 'tenancy' as const;

/** Billing lifecycle scans (BILLING §7): trial expiry, period end, grace, suspension, override expiry, provisioning-scan. */
export const BILLING_LIFECYCLE_QUEUE = 'billing.lifecycle' as const;

/** A repeatable job owned by the worker (BullMQ job scheduler `every`, one processor per job name). */
export interface ScheduledJob {
  queue: string;
  /** Job name = scheduler id (one scheduler per name). */
  name: string;
  everyMs: number;
  run(): Promise<unknown>;
}

/** Email delivery queue — its consumer runs with the core DB role (inbox in `core.inbox_events`). */
export const NOTIFICATIONS_QUEUE = EVENT_QUEUES.NOTIFICATIONS;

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

/**
 * Per-queue overrides. Notification jobs may carry one-time links: completed jobs are removed at once and
 * failed ones kept 24 h only (the outbox row is scrubbed after delivery).
 */
export const JOB_OPTIONS_BY_QUEUE: Readonly<Record<string, JobsOptions>> = {
  [NOTIFICATIONS_QUEUE]: { ...EVENT_JOB_OPTIONS, removeOnComplete: true, removeOnFail: { age: 24 * 3600 } },
};

export const jobOptionsFor = (queue: string): JobsOptions => JOB_OPTIONS_BY_QUEUE[queue] ?? EVENT_JOB_OPTIONS;

/** BullMQ needs `maxRetriesPerRequest: null` (blocking commands) — separate from service-kit's Redis client. */
export function bullConnection(url: string, connectionName: string): ConnectionOptions {
  return { url, connectionName, maxRetriesPerRequest: null, enableOfflineQueue: true };
}
