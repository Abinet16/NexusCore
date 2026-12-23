import { parseIntent } from '../modules/checkout/domain/checkout-intent.js';
import { pricePerDay, prorate } from '../modules/subscriptions/domain/proration.js';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const base = { oldCurrency: 'USD', newCurrency: 'USD', periodStart: d('2026-06-01'), periodEnd: d('2026-07-01') }; // 30 days

describe('prorate (BILLING §7)', () => {
  it('same day as the period start: the whole period is unused', () => {
    expect(prorate({ ...base, oldAmountMinor: 3000, newAmountMinor: 9000, now: d('2026-06-01') })).toEqual({
      creditMinor: 3000,
      chargeMinor: 9000,
      netMinor: 6000,
      totalDays: 30,
      remainingDays: 30,
    });
  });

  it('mid period: 15 of 30 days left', () => {
    const r = prorate({ ...base, oldAmountMinor: 3000, newAmountMinor: 9000, now: d('2026-06-16') });
    expect(r).toMatchObject({ creditMinor: 1500, chargeMinor: 4500, netMinor: 3000, remainingDays: 15 });
  });

  it('last day: a started day counts as unused (ceil), rounding half-up', () => {
    const r = prorate({
      ...base,
      oldAmountMinor: 1000,
      newAmountMinor: 2500,
      now: new Date('2026-06-30T10:00:00.000Z'),
    });
    expect(r.remainingDays).toBe(1);
    expect(r.creditMinor).toBe(33); // 1000/30 = 33.33
    expect(r.chargeMinor).toBe(83); // 2500/30 = 83.33
    expect(prorate({ ...base, oldAmountMinor: 15, newAmountMinor: 45, now: d('2026-06-30') }).creditMinor).toBe(1); // 0.5 → 1
  });

  it('at or after the period end nothing remains', () => {
    const r = prorate({ ...base, oldAmountMinor: 3000, newAmountMinor: 9000, now: d('2026-07-01') });
    expect(r).toMatchObject({ remainingDays: 0, creditMinor: 0, chargeMinor: 0, netMinor: 0 });
    expect(prorate({ ...base, oldAmountMinor: 3000, newAmountMinor: 9000, now: d('2026-08-01') }).remainingDays).toBe(
      0,
    );
  });

  it('before the period start is clamped to the full period', () => {
    expect(prorate({ ...base, oldAmountMinor: 3000, newAmountMinor: 9000, now: d('2026-05-01') }).remainingDays).toBe(
      30,
    );
  });

  it('monthly → annual restarts the period: full new price, credit for the unused old month', () => {
    const r = prorate({
      ...base,
      oldAmountMinor: 3000,
      newAmountMinor: 30000,
      now: d('2026-06-16'),
      restartPeriod: true,
    });
    expect(r).toMatchObject({ creditMinor: 1500, chargeMinor: 30000, netMinor: 28500 });
  });

  it('annual → monthly can net negative (the service rejects it)', () => {
    const r = prorate({
      oldCurrency: 'USD',
      newCurrency: 'USD',
      oldAmountMinor: 36000,
      newAmountMinor: 4000,
      periodStart: d('2026-01-01'),
      periodEnd: d('2027-01-01'),
      now: d('2026-02-01'),
      restartPeriod: true,
    });
    expect(r.creditMinor).toBeGreaterThan(30000);
    expect(r.netMinor).toBeLessThan(0);
  });

  it('rejects currency mismatch, bad periods and non-integer amounts', () => {
    expect(() =>
      prorate({ ...base, newCurrency: 'ETB', oldAmountMinor: 1, newAmountMinor: 2, now: d('2026-06-10') }),
    ).toThrow(/currenc/);
    expect(() =>
      prorate({ ...base, periodEnd: base.periodStart, oldAmountMinor: 1, newAmountMinor: 2, now: d('2026-06-10') }),
    ).toThrow(RangeError);
    expect(() => prorate({ ...base, oldAmountMinor: 1.5, newAmountMinor: 2, now: d('2026-06-10') })).toThrow(
      RangeError,
    );
    expect(() => prorate({ ...base, oldAmountMinor: -1, newAmountMinor: 2, now: d('2026-06-10') })).toThrow(RangeError);
  });

  it('handles large amounts without precision loss', () => {
    const r = prorate({
      ...base,
      oldAmountMinor: 9_000_000_000_000,
      newAmountMinor: 9_000_000_000_000,
      now: d('2026-06-16'),
    });
    expect(r.creditMinor).toBe(4_500_000_000_000);
  });
});

describe('pricePerDay', () => {
  it('compares monthly and annual prices per day', () => {
    expect(pricePerDay({ amountMinor: 3000n, interval: 'MONTH', intervalCount: 1 })).toBeCloseTo(100);
    expect(pricePerDay({ amountMinor: 36500n, interval: 'YEAR', intervalCount: 1 })).toBeCloseTo(100);
  });
});

describe('parseIntent', () => {
  it('reads only well-formed intents', () => {
    expect(parseIntent({ intent: { kind: 'new_subscription', planPriceId: 'p' } })).toEqual({
      kind: 'new_subscription',
      planPriceId: 'p',
    });
    expect(
      parseIntent({ intent: { kind: 'upgrade', planPriceId: 'p', fromPlanPriceId: 'f', subscriptionId: 's' } }),
    ).toMatchObject({ restartPeriod: false });
    expect(parseIntent({ intent: { kind: 'upgrade', planPriceId: 'p' } })).toBeNull();
    expect(parseIntent(null)).toBeNull();
  });
});
