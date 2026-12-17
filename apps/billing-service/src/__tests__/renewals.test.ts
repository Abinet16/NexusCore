import { parseIntent } from '../modules/checkout/domain/checkout-intent.js';
import {
  attemptKey,
  isAttemptDue,
  MAX_COLLECTION_ATTEMPTS,
  needsRenewalInvoice,
  nextAttemptAt,
  reconcileCutoff,
  renewalPriceChoice,
} from '../modules/renewals/domain/renewal-schedule.js';

const t = (s: string) => new Date(`${s}Z`);
const NOW = t('2026-07-01T00:00:00.000');
const HOUR = 3_600_000;
const sub = (over: Partial<Parameters<typeof needsRenewalInvoice>[0]> = {}) => ({
  status: 'ACTIVE',
  cancelAtPeriodEnd: false,
  currentPeriodEnd: new Date(NOW.getTime() + 30 * 60_000),
  nextAmountMinor: 1900n,
  ...over,
});

describe('needsRenewalInvoice', () => {
  it('selects paid ACTIVE subscriptions ending within the lead time', () => {
    expect(needsRenewalInvoice(sub(), NOW, 1)).toBe(true);
    expect(needsRenewalInvoice(sub({ currentPeriodEnd: new Date(NOW.getTime() - 5 * HOUR) }), NOW, 1)).toBe(true); // overdue scan
    expect(needsRenewalInvoice(sub({ currentPeriodEnd: new Date(NOW.getTime() + 2 * HOUR) }), NOW, 1)).toBe(false);
    expect(needsRenewalInvoice(sub({ currentPeriodEnd: new Date(NOW.getTime() + 2 * HOUR) }), NOW, 3)).toBe(true);
  });

  it('skips free, cancelling and non-active subscriptions', () => {
    expect(needsRenewalInvoice(sub({ nextAmountMinor: 0n }), NOW, 1)).toBe(false);
    expect(needsRenewalInvoice(sub({ cancelAtPeriodEnd: true }), NOW, 1)).toBe(false);
    for (const status of ['PAST_DUE', 'SUSPENDED', 'TRIALING', 'CANCELLED']) {
      expect(needsRenewalInvoice(sub({ status }), NOW, 1)).toBe(false);
    }
  });
});

describe('renewalPriceChoice', () => {
  const end = t('2026-07-01T00:00:00.000');
  it('uses the scheduled downgrade target when effective by the period end', () => {
    expect(renewalPriceChoice('cur', 'next', end, end)).toEqual({ price: 'next', isScheduledChange: true });
    expect(renewalPriceChoice('cur', 'next', new Date(end.getTime() - 1), end).price).toBe('next');
  });
  it('keeps the current price without or before a scheduled change', () => {
    expect(renewalPriceChoice('cur', null, null, end)).toEqual({ price: 'cur', isScheduledChange: false });
    expect(renewalPriceChoice('cur', 'next', new Date(end.getTime() + 1), end).price).toBe('cur');
  });
});

describe('collection schedule', () => {
  const issued = t('2026-06-30T23:00:00.000');
  const due = t('2026-07-01T00:00:00.000');
  const day = (n: number) => new Date(due.getTime() + n * 86_400_000);

  it('attempt 1 at issue, retries at due + 1 / 3 / 5 days, then never', () => {
    expect(nextAttemptAt(0, issued, due)).toEqual(issued);
    expect(nextAttemptAt(1, issued, due)).toEqual(day(1));
    expect(nextAttemptAt(2, issued, due)).toEqual(day(3));
    expect(nextAttemptAt(3, issued, due)).toEqual(day(5));
    expect(nextAttemptAt(MAX_COLLECTION_ATTEMPTS, issued, due)).toBeNull();
  });

  it('isAttemptDue honours the schedule and the attempt bound', () => {
    expect(isAttemptDue(0, issued, due, issued)).toBe(true);
    expect(isAttemptDue(1, issued, due, day(0))).toBe(false);
    expect(isAttemptDue(1, issued, due, day(1))).toBe(true);
    expect(isAttemptDue(3, issued, due, day(4))).toBe(false);
    expect(isAttemptDue(3, issued, due, day(5))).toBe(true);
    expect(isAttemptDue(4, issued, due, day(30))).toBe(false);
    expect(MAX_COLLECTION_ATTEMPTS).toBe(4);
  });

  it('attempt keys follow BILLING §5.3', () => {
    expect(attemptKey('inv', 2)).toBe('invoice:inv:attempt:2');
  });
});

describe('reconcileCutoff / renewal intent', () => {
  it('cutoff is now minus the minimum age', () => {
    expect(reconcileCutoff(NOW, 10)).toEqual(new Date(NOW.getTime() - 600_000));
  });

  it('parses and validates the renewal intent', () => {
    const intent = { kind: 'renewal', planPriceId: 'p', subscriptionId: 's', periodStart: 'a', periodEnd: 'b' };
    expect(parseIntent({ intent })).toEqual(intent);
    expect(parseIntent({ intent: { ...intent, periodEnd: undefined } })).toBeNull();
  });
});
