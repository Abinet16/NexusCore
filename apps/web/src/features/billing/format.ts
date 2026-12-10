import { CURRENCY_EXPONENTS, DEFAULT_CURRENCY_EXPONENT, type PlanPriceView } from '@nexuscore/contracts';

export function formatMoney(amountMinor: number, currency: string): string {
  const exponent = CURRENCY_EXPONENTS[currency] ?? DEFAULT_CURRENCY_EXPONENT;
  return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amountMinor / 10 ** exponent);
}

export function formatPrice(price: PlanPriceView): string {
  if (price.amountMinor === 0) return 'Free';
  const every = price.intervalCount === 1 ? price.interval : `${price.intervalCount} ${price.interval}s`;
  return `${formatMoney(price.amountMinor, price.currency)} / ${every}`;
}

export const formatLimit = (limit: number | null) => (limit === null ? 'Unlimited' : limit.toLocaleString());
