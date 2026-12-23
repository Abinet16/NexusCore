/**
 * Pure selection / schedule rules of the renewal, collection and reconciliation scans (BILLING §5.4, §7).
 * No I/O: unit-tested in `renewals.test.ts`.
 */
import { addDays } from '../../subscriptions/domain/periods.js';

/** Charge attempts per renewal invoice: #1 as soon as it is issued, then due + 1 / 3 / 5 days (all inside the 7-day grace). */
export const RETRY_OFFSET_DAYS = [1, 3, 5] as const;
export const MAX_COLLECTION_ATTEMPTS = RETRY_OFFSET_DAYS.length + 1;

/** `payments.idempotency_key` of attempt `n` (1-based) of an invoice (BILLING §5.3). */
export const attemptKey = (invoiceId: string, attempt: number): string => `invoice:${invoiceId}:attempt:${attempt}`;
export const attemptKeyPrefix = (invoiceId: string): string => `invoice:${invoiceId}:attempt:`;

/** When attempt `attemptsMade + 1` may run; `null` once the attempts are exhausted. */
export function nextAttemptAt(attemptsMade: number, issuedAt: Date, dueAt: Date): Date | null {
  if (attemptsMade >= MAX_COLLECTION_ATTEMPTS) return null;
  if (attemptsMade === 0) return issuedAt;
  return addDays(dueAt, RETRY_OFFSET_DAYS[attemptsMade - 1]!);
}

export const isAttemptDue = (attemptsMade: number, issuedAt: Date, dueAt: Date, now: Date): boolean => {
  const at = nextAttemptAt(attemptsMade, issuedAt, dueAt);
  return at !== null && at <= now;
};

export interface RenewalCandidateFacts {
  status: string;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date;
  /** Amount of the price that will be billed for the next period (scheduled downgrade target when due). */
  nextAmountMinor: bigint;
}

/** Is a subscription due for a renewal invoice at `now` (lead time in hours before the period end)? */
export function needsRenewalInvoice(sub: RenewalCandidateFacts, now: Date, leadHours: number): boolean {
  return (
    sub.status === 'ACTIVE' &&
    !sub.cancelAtPeriodEnd &&
    sub.nextAmountMinor > 0n &&
    sub.currentPeriodEnd.getTime() <= now.getTime() + leadHours * 3_600_000
  );
}

/** Which price renews: a scheduled change effective at (or before) the period end wins over the current price. */
export function renewalPriceChoice<P>(
  current: P,
  scheduled: P | null,
  scheduledChangeAt: Date | null,
  periodEnd: Date,
): { price: P; isScheduledChange: boolean } {
  if (scheduled && scheduledChangeAt && scheduledChangeAt <= periodEnd)
    return { price: scheduled, isScheduledChange: true };
  return { price: current, isScheduledChange: false };
}

export const reconcileCutoff = (now: Date, minAgeMinutes: number): Date =>
  new Date(now.getTime() - minAgeMinutes * 60_000);

/** A PENDING payment that never got a provider reference (provider timeout on create) is failed after this long. */
export const NO_REFERENCE_TIMEOUT_MS = 60 * 60_000;
