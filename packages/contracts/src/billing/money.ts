/**
 * Money: integer minor units + ISO-4217 currency (ADR-0008). Never floats.
 */
export type CurrencyCode = string; // ^[A-Z]{3}$

export interface Money {
  /** Integer minor units (e.g. cents, santim). Must satisfy Number.isSafeInteger. */
  amountMinor: number;
  currency: CurrencyCode;
}

/** Minor-unit exponent per currency; default 2 when absent. Used by adapters for major-unit conversion. */
export const CURRENCY_EXPONENTS: Readonly<Record<string, number>> = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  ETB: 2,
  KES: 2,
  JPY: 0,
};

export const DEFAULT_CURRENCY_EXPONENT = 2;
