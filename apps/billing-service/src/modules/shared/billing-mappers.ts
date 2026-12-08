/** DB (Prisma upper-case enums, BigInt money) → API (lower-case snake, numbers) mappers (API-CONTRACTS §1). */
import type {
  BillingInterval,
  FeatureType,
  MeterResetPeriod,
  PlanPriceView,
  SubscriptionStatus,
} from '@nexuscore/contracts';
import { bigintToSafeNumber } from '@nexuscore/service-kit';

type Upper<T extends string> = Uppercase<T>;

export const lower = <T extends string>(value: Upper<T>): T => value.toLowerCase() as T;
export const upper = <T extends string>(value: T): Upper<T> => value.toUpperCase() as Upper<T>;

export const toStatus = (s: string): SubscriptionStatus => s.toLowerCase() as SubscriptionStatus;
export const toDbStatus = (s: SubscriptionStatus) =>
  s.toUpperCase() as 'TRIALING' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'CANCELLED' | 'EXPIRED';
export const toFeatureType = (t: string): FeatureType => t.toLowerCase() as FeatureType;
export const toResetPeriod = (p: string | null): MeterResetPeriod | null =>
  p === null ? null : (p.toLowerCase() as MeterResetPeriod);
export const toInterval = (i: string): BillingInterval => i.toLowerCase() as BillingInterval;

export const money = (value: bigint): number => bigintToSafeNumber(value);
export const optionalLimit = (value: bigint | null): number | null => (value === null ? null : money(value));

export interface PriceRow {
  id: string;
  currency: string;
  amountMinor: bigint;
  interval: string;
  intervalCount: number;
  isActive: boolean;
}

export const toPriceView = (p: PriceRow): PlanPriceView => ({
  id: p.id,
  currency: p.currency,
  amountMinor: money(p.amountMinor),
  interval: toInterval(p.interval),
  intervalCount: p.intervalCount,
  isActive: p.isActive,
});

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
