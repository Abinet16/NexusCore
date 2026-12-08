/**
 * Integration-event consumer contract (ADR-0015, ARCHITECTURE §5.3 `events/`, §9).
 *
 * Each domain library (`@nexuscore/core-api/domain`, `@nexuscore/billing-service/domain`) exports its
 * handlers; the worker runs them on the domain's consumer queue (`events.core` / `events.billing`)
 * inside `consumeOnce`, i.e. in ONE transaction of that domain's Prisma client together with the
 * `inbox_events (event_id, consumer)` insert. A redelivered event therefore never repeats the effect.
 */
import type { IntegrationEvent } from '@nexuscore/contracts';

export interface IntegrationEventHandler<TTx = unknown> {
  /** Inbox consumer name, unique per domain, e.g. `billing.org-provisioning`. */
  readonly consumer: string;
  /** Event types this handler reacts to (must be routed to the domain's queue by `EVENT_SUBSCRIPTIONS`). */
  readonly eventTypes: readonly string[];
  /** Applies the effect using `tx` only (same transaction as the inbox row). Throw to retry. */
  handle(event: IntegrationEvent, tx: TTx): Promise<void>;
  /** Interactive transaction timeout for this handler (default: Prisma's 5 s). */
  readonly transactionTimeoutMs?: number;
}
