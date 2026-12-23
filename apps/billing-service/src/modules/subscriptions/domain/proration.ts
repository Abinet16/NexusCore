/**
 * Pure proration maths (BILLING §7). Integer minor units only, BigInt intermediates.
 *
 *   totalDays     = ceil((periodEnd − periodStart) / 1 day)
 *   remainingDays = ceil((periodEnd − now) / 1 day), clamped to [0, totalDays]   (a started day counts as unused)
 *   credit        = round_half_up(oldAmount × remainingDays / totalDays)          (unused time of the old price)
 *   charge        = round_half_up(newAmount × remainingDays / totalDays)          (remaining time of the new price)
 *
 * With `restartPeriod` (interval change) the new price is charged in full for a period starting now; the credit
 * for the unused rest of the old period is unchanged. Credits never cross currencies: a currency change must
 * not call this (it bills the new price in full, no credit) and a mismatch here is rejected.
 */
const DAY_MS = 86_400_000;

export interface ProrationInput {
  oldAmountMinor: number;
  oldCurrency: string;
  newAmountMinor: number;
  newCurrency: string;
  periodStart: Date;
  periodEnd: Date;
  now: Date;
  /** New period starts now (interval change): charge the full new price. */
  restartPeriod?: boolean;
}

export interface ProrationResult {
  /** Unused value of the old price, ≥ 0 (booked as a negative PRORATION line). */
  creditMinor: number;
  /** New price for the remaining time (or in full when the period restarts), ≥ 0. */
  chargeMinor: number;
  /** charge − credit (may be ≤ 0; the caller decides what that means). */
  netMinor: number;
  totalDays: number;
  remainingDays: number;
}

const mulDivHalfUp = (amount: number, num: number, den: number): number => {
  const n = BigInt(amount) * BigInt(num);
  const d = BigInt(den);
  return Number((2n * n + d) / (2n * d));
};

const assertAmount = (v: number, name: string) => {
  if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`${name} must be a non-negative integer (minor units).`);
};

export function prorate(input: ProrationInput): ProrationResult {
  if (input.oldCurrency !== input.newCurrency) {
    throw new RangeError(`Cannot prorate across currencies (${input.oldCurrency} → ${input.newCurrency}).`);
  }
  assertAmount(input.oldAmountMinor, 'oldAmountMinor');
  assertAmount(input.newAmountMinor, 'newAmountMinor');
  const periodMs = input.periodEnd.getTime() - input.periodStart.getTime();
  if (!(periodMs > 0)) throw new RangeError('periodEnd must be after periodStart.');
  const totalDays = Math.ceil(periodMs / DAY_MS);
  const remainingDays = Math.min(
    totalDays,
    Math.max(0, Math.ceil((input.periodEnd.getTime() - input.now.getTime()) / DAY_MS)),
  );
  const creditMinor = mulDivHalfUp(input.oldAmountMinor, remainingDays, totalDays);
  const chargeMinor = input.restartPeriod
    ? input.newAmountMinor
    : mulDivHalfUp(input.newAmountMinor, remainingDays, totalDays);
  return { creditMinor, chargeMinor, netMinor: chargeMinor - creditMinor, totalDays, remainingDays };
}

/** Price per day in minor units; upgrades / downgrades are compared on this across intervals. */
export const pricePerDay = (p: { amountMinor: bigint; interval: string; intervalCount: number }): number =>
  Number(p.amountMinor) / ((p.interval === 'YEAR' ? 365 : 30) * p.intervalCount);
