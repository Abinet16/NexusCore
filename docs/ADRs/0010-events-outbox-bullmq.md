# ADR-0010: Domain events, transactional outbox, BullMQ

- Status: Accepted · Date: 2026-12-05 · Extended by [ADR-0015](./0015-cross-service-consistency.md) (per-service outboxes, inbox, cross-service events)

## Decision
- Synchronous in-process events (EventEmitter2) for same-transaction reactions.
- Side effects that must happen after commit (emails, module lifecycle hooks, notifications, external calls) are written to `outbox_events` in the same transaction as the state change, relayed by the worker (`FOR UPDATE SKIP LOCKED`) into BullMQ queues.
- BullMQ (Redis) for all background work: webhooks processing, renewals, reconciliation, PDFs, emails, scans. Jobs are idempotent with deterministic job ids where duplicates are possible.

## Consequences
+ No lost or phantom events across DB/Redis; retries and backoff built in.
− Extra relay latency (~seconds); outbox table needs cleanup.
