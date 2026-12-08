/**
 * UsageMeter (BILLING §6.4): hot counting of METERED features in Redis, usable by every service.
 *
 *   INCRBY usage:{orgId}:{featureKey}:{periodStartIso} quantity   (+ EXPIRE so finished periods disappear)
 *
 * The period start comes from the entitlement snapshot's `meterPeriods`. The worker job
 * `usage.flush-counters` copies the counters into `billing.usage_counters` every minute; Redis stays the
 * authoritative running total of an open period.
 */
import { REDIS_KEYS } from '@nexuscore/contracts';
import type { Redis } from 'ioredis';

/** Counters live 62 days: longer than any billing period + flush lag. */
export const USAGE_COUNTER_TTL_SECONDS = 62 * 24 * 3600;

export interface ParsedUsageCounterKey {
  organizationId: string;
  featureKey: string;
  periodStart: string;
}

/** Inverse of `REDIS_KEYS.usageCounter` (feature keys never contain `:`; ISO timestamps do). */
export function parseUsageCounterKey(key: string): ParsedUsageCounterKey | null {
  const match = /^usage:([0-9a-f-]{36}):([^:]+):(.+)$/i.exec(key);
  if (!match) return null;
  const [, organizationId, featureKey, periodStart] = match;
  if (Number.isNaN(Date.parse(periodStart!))) return null;
  return { organizationId: organizationId!, featureKey: featureKey!, periodStart: periodStart! };
}

export class UsageMeter {
  constructor(private readonly redis: Pick<Redis, 'multi'>) {}

  /** Adds `quantity` to the period counter and returns the new running total. */
  async record(organizationId: string, featureKey: string, periodStartIso: string, quantity = 1): Promise<number> {
    const key = REDIS_KEYS.usageCounter(organizationId, featureKey, periodStartIso);
    const results = await this.redis.multi().incrby(key, quantity).expire(key, USAGE_COUNTER_TTL_SECONDS).exec();
    const [error, value] = results?.[0] ?? [new Error('usage counter transaction aborted'), null];
    if (error) throw error;
    return Number(value);
  }
}
