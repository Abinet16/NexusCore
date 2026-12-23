import { formatInvoiceNumber, invoiceSequenceId } from '../modules/invoices/domain/invoice-number.js';
import { canFinalize, canVoid } from '../modules/invoices/domain/invoice-state.js';
import { computeTotals, lineAmount, taxOn } from '../modules/invoices/domain/invoice-totals.js';

describe('invoice totals', () => {
  it('sums lines, discounts and tax', () => {
    const t = computeTotals(
      [
        { type: 'SUBSCRIPTION', amountMinor: 10_000 },
        { type: 'PRORATION', amountMinor: -2_500 },
        { type: 'DISCOUNT', amountMinor: -1_000 },
      ],
      { taxRateBps: 1500 },
    );
    // taxable 6500 → 15% = 975
    expect(t).toEqual({
      subtotalMinor: 7_500,
      discountMinor: 1_000,
      taxRateBps: 1500,
      taxMinor: 975,
      totalMinor: 7_475,
    });
  });

  it('defaults to zero tax and honours tax exemption', () => {
    expect(computeTotals([{ type: 'SUBSCRIPTION', amountMinor: 999 }], { taxRateBps: 0 })).toMatchObject({
      taxMinor: 0,
      totalMinor: 999,
    });
    expect(
      computeTotals([{ type: 'SUBSCRIPTION', amountMinor: 999 }], { taxRateBps: 1500, taxExempt: true }),
    ).toMatchObject({
      taxRateBps: 0,
      taxMinor: 0,
      totalMinor: 999,
    });
  });

  it('rounds tax half-up and skips non-positive bases', () => {
    expect(taxOn(10, 500)).toBe(1); // 0.5 → 1
    expect(taxOn(9, 500)).toBe(0); // 0.45 → 0
    expect(taxOn(-500, 1500)).toBe(0);
    expect(computeTotals([{ type: 'PRORATION', amountMinor: -500 }], { taxRateBps: 1500 })).toMatchObject({
      totalMinor: -500,
      taxMinor: 0,
    });
  });

  it('keeps integer precision for large amounts and rejects non-integers', () => {
    expect(taxOn(900_000_000_000_001, 1)).toBe(90_000_000_000);
    expect(() => lineAmount(1, 1.5)).toThrow(RangeError);
    expect(() => lineAmount(0, 100)).toThrow(RangeError);
    expect(() => taxOn(100, 10_001)).toThrow(RangeError);
    expect(lineAmount(3, 1_999)).toBe(5_997);
  });
});

describe('invoice numbering and state', () => {
  it('formats per-year numbers', () => {
    expect(invoiceSequenceId(2026)).toBe('INV-2026');
    expect(formatInvoiceNumber(2026, 123)).toBe('INV-2026-000123');
    expect(formatInvoiceNumber(2026, 1_234_567)).toBe('INV-2026-1234567');
    expect(() => formatInvoiceNumber(2026, 0)).toThrow(RangeError);
  });

  it('only drafts finalise; only unpaid open invoices void', () => {
    expect(canFinalize('DRAFT')).toBe(true);
    expect(canFinalize('OPEN')).toBe(false);
    expect(canVoid('OPEN', 0)).toBe(true);
    expect(canVoid('OPEN', 100)).toBe(false);
    expect(canVoid('DRAFT', 0)).toBe(false);
    expect(canVoid('PAID', 0)).toBe(false);
  });
});
