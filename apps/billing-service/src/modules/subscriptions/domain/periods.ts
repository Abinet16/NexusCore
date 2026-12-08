/** Billing period arithmetic (UTC). Month steps clamp to the last day of the target month (Jan 31 + 1 M = Feb 28/29). */
export type IntervalUnit = 'MONTH' | 'YEAR';

export function addMonthsClamped(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

export const addInterval = (date: Date, unit: IntervalUnit, count: number): Date =>
  addMonthsClamped(date, unit === 'YEAR' ? 12 * count : count);

export const addDays = (date: Date, days: number): Date => new Date(date.getTime() + days * 86_400_000);

/** First instant of the UTC calendar month containing `date`. */
export const calendarMonthStart = (date: Date): Date =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));

export const NEVER_PERIOD_START = new Date(0);
