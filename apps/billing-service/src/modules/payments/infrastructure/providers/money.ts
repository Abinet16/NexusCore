/** Shared major/minor unit helpers for hosted-checkout providers that speak decimal major units (Chapa, ArifPay). */
import type { Money } from '@nexuscore/contracts';
import { CURRENCY_EXPONENTS, DEFAULT_CURRENCY_EXPONENT } from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';

const exponentOf = (currency: string): number => CURRENCY_EXPONENTS[currency] ?? DEFAULT_CURRENCY_EXPONENT;

/** Integer minor units -> decimal major-unit string (no floats), e.g. 1999 ETB -> "19.99". */
export const toMajorUnitString = (money: Money): string => {
  const exp = exponentOf(money.currency);
  const abs = Math.abs(money.amountMinor)
    .toString()
    .padStart(exp + 1, '0');
  const int = abs.slice(0, abs.length - exp);
  const frac = abs.slice(abs.length - exp);
  return `${money.amountMinor < 0 ? '-' : ''}${int}${exp > 0 ? `.${frac}` : ''}`;
};

/** Decimal major-unit string/number from the provider -> integer minor units; throws on malformed input. */
export const fromMajorUnits = (value: string | number | undefined | null, currency: string): number => {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value ?? '').trim());
  if (!m) throw new AppException('PAYMENT_PROVIDER_ERROR', 'The payment provider returned an invalid amount.');
  const exp = exponentOf(currency);
  const frac = (m[3] ?? '').padEnd(exp, '0');
  if (frac.length > exp && /[1-9]/.test(frac.slice(exp)))
    throw new AppException('PAYMENT_PROVIDER_ERROR', 'The payment provider returned an invalid amount.');
  const minor = Number(`${m[2]}${frac.slice(0, exp)}`);
  return m[1] ? -minor : minor;
};
