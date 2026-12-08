/**
 * Inbox (ADR-0015, docs/DATABASE.md §inbox_events): exactly-once *effects* for at-least-once delivery.
 * The inbox row is inserted in the same transaction as the consumer's effect; a duplicate delivery
 * inserts nothing (`ON CONFLICT DO NOTHING` via `skipDuplicates`, which — unlike catching P2002 — does
 * not abort the Postgres transaction) and the effect is skipped.
 */
import type { IntegrationEvent } from '@nexuscore/contracts';

export interface InboxRowData {
  eventId: string;
  consumer: string;
  eventType: string;
}

export interface InboxTransaction {
  inboxEvent: { createMany(args: { data: InboxRowData[]; skipDuplicates?: boolean }): Promise<{ count: number }> };
}

/** Returns true if this (event, consumer) pair is new and the effect must run. */
export async function claimInboxEvent(tx: InboxTransaction, row: InboxRowData): Promise<boolean> {
  const { count } = await tx.inboxEvent.createMany({ data: [row], skipDuplicates: true });
  return count === 1;
}

export interface InboxClient<TTx extends InboxTransaction> {
  $transaction<R>(fn: (tx: TTx) => Promise<R>, options?: { maxWait?: number; timeout?: number }): Promise<R>;
}

export type ConsumeResult<R> = { status: 'processed'; result: R } | { status: 'duplicate' };

/** Runs `effect` once per (event.id, consumer) inside one transaction with the inbox insert. */
export async function consumeOnce<TTx extends InboxTransaction, R>(
  client: InboxClient<TTx>,
  event: Pick<IntegrationEvent, 'id' | 'type'>,
  consumer: string,
  effect: (tx: TTx) => Promise<R>,
  /** Interactive-transaction limits (e.g. a longer `timeout` for consumers that call an SMTP server). */
  transactionOptions?: { maxWait?: number; timeout?: number },
): Promise<ConsumeResult<R>> {
  return client.$transaction(async (tx) => {
    const fresh = await claimInboxEvent(tx, { eventId: event.id, consumer, eventType: event.type });
    if (!fresh) return { status: 'duplicate' } as const;
    return { status: 'processed', result: await effect(tx) } as const;
  }, transactionOptions);
}
