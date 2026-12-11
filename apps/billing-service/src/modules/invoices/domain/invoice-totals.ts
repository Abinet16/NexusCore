/**
 * Pure invoice maths (BILLING §7): integer minor units only, tax rate in basis points.
 *   subtotal = Σ non-discount items (PRORATION / ADJUSTMENT credits are negative lines)
 *   discount = −Σ DISCOUNT items          tax = round_half_up((subtotal − discount) × bps / 10000)
 *   total    = (subtotal − discount) + tax, no tax on a non-positive base
 * Arithmetic runs in BigInt so large amounts never lose precision; results must be safe integers.
 */
export type InvoiceItemKind = 'SUBSCRIPTION' | 'PRORATION' | 'USAGE' | 'DISCOUNT' | 'ADJUSTMENT';

export interface TotalsItem {
  type: InvoiceItemKind;
  amountMinor: number;
}

export interface InvoiceTotals {
  subtotalMinor: number;
  discountMinor: number;
  taxRateBps: number;
  taxMinor: number;
  totalMinor: number;
}

const toSafe = (value: bigint): number => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError('Invoice amount exceeds the safe integer range.');
  return n;
};

/** `quantity × unit` for a line; both must be integers. */
export function lineAmount(quantity: number, unitAmountMinor: number): number {
  if (!Number.isInteger(quantity) || quantity < 1) throw new RangeError('quantity must be a positive integer.');
  if (!Number.isInteger(unitAmountMinor)) throw new RangeError('unit amount must be an integer (minor units).');
  return toSafe(BigInt(quantity) * BigInt(unitAmountMinor));
}

/** Tax on a non-negative taxable base, half-up. */
export function taxOn(taxableMinor: number, taxRateBps: number): number {
  if (!Number.isInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10_000) {
    throw new RangeError('taxRateBps must be an integer between 0 and 10000.');
  }
  if (taxableMinor <= 0) return 0;
  return toSafe((BigInt(taxableMinor) * BigInt(taxRateBps) + 5_000n) / 10_000n);
}

export function computeTotals(
  items: readonly TotalsItem[],
  opts: { taxRateBps: number; taxExempt?: boolean },
): InvoiceTotals {
  let subtotal = 0n;
  let discount = 0n;
  for (const item of items) {
    if (!Number.isInteger(item.amountMinor)) throw new RangeError('item amount must be an integer (minor units).');
    if (item.type === 'DISCOUNT') discount -= BigInt(item.amountMinor);
    else subtotal += BigInt(item.amountMinor);
  }
  const taxRateBps = opts.taxExempt ? 0 : opts.taxRateBps;
  const taxable = toSafe(subtotal - discount);
  const tax = taxOn(taxable, taxRateBps);
  return {
    subtotalMinor: toSafe(subtotal),
    discountMinor: toSafe(discount),
    taxRateBps,
    taxMinor: tax,
    totalMinor: taxable + tax, // DB check: total = subtotal - discount + tax
  };
}
