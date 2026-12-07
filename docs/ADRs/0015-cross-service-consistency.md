# ADR-0015: Cross-service consistency — outbox/inbox events and choreographed sagas

- Status: Accepted (2026-12-07) · Extends: ADR-0010 · Related: ADR-0012, ADR-0013

## Decision
- Each service writes domain events to its own `outbox_events` table in the same transaction as the state change (with `traceparent`). The worker relays both outboxes to BullMQ **per-consumer queues** (`events.core`, `events.billing`, `events.notifications`, `events.audit`) according to a static subscription map in `@nexuscore/contracts` (`EVENT_SUBSCRIPTIONS`).
- Delivery is at-least-once; consumers are idempotent via `inbox_events (event_id, consumer)` written in the same transaction as the consumer's effect.
- Event envelope `IntegrationEvent<T>` (id, type, version, source, organizationId, occurredAt, traceparent, payload); payload schemas are versioned in contracts; consumers ignore unknown fields.
- Sagas are **choreographed** (no orchestrator service): org provisioning, org deletion, entitlement-driven module deactivation (ARCHITECTURE §7). Each saga step is idempotent and has a reconciliation job for stuck states.
- Cross-service reads that need freshness use internal APIs; caches are invalidated by version counters (`authz_version`, `entitlements_version`) published both in Redis (immediately) and by events (durably).

## Consequences
+ No distributed transactions; failure of one service never rolls back the other's committed state.
− Temporary inconsistency windows (seconds) are accepted and documented; reconciliation jobs are mandatory.
