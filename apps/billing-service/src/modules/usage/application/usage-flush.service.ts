/**
 * `usage.flush-counters` (BILLING §6.4): copies Redis usage counters into `usage_counters`.
 * Redis holds the running total of an open period, so the flush writes the absolute value monotonically
 * (never a delta): running it twice, or from two workers, is idempotent.
 */
import { Inject, Injectable } from '@nestjs/common';
import { parseUsageCounterKey, REDIS_CLIENT, type Redis } from '@nexuscore/service-kit';

import { UsageRepository } from '../infrastructure/usage.repository.js';

export const USAGE_FLUSH_JOB = 'usage.flush-counters' as const;

const NEVER_END = new Date('9999-12-31T00:00:00.000Z');

export interface FlushResult {
  scanned: number;
  flushed: number;
  skipped: number;
}

@Injectable()
export class UsageFlushService {
  constructor(
    private readonly repo: UsageRepository,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async flush(): Promise<FlushResult> {
    const entries: { organizationId: string; featureKey: string; periodStart: Date; used: bigint }[] = [];
    let skipped = 0;
    let scanned = 0;
    let cursor = '0';
    do {
      const [next, keys] = await this.redis.scan(cursor, 'MATCH', 'usage:*', 'COUNT', 500);
      cursor = next;
      for (const key of keys) {
        scanned++;
        const parsed = parseUsageCounterKey(key);
        const raw = parsed ? await this.redis.get(key) : null;
        if (!parsed || raw === null || !/^\d+$/.test(raw)) {
          skipped++;
          continue;
        }
        entries.push({
          organizationId: parsed.organizationId.toLowerCase(),
          featureKey: parsed.featureKey,
          periodStart: new Date(parsed.periodStart),
          used: BigInt(raw),
        });
      }
    } while (cursor !== '0');
    if (entries.length === 0) return { scanned, flushed: 0, skipped };

    const features = await this.repo.featureIds([...new Set(entries.map((e) => e.featureKey))]);
    const accounts = await this.repo.accountsExisting([...new Set(entries.map((e) => e.organizationId))]);
    let flushed = 0;
    for (const e of entries) {
      const feature = features.get(e.featureKey);
      if (!feature || !accounts.has(e.organizationId)) {
        skipped++;
        continue;
      }
      await this.repo.raiseCounter({
        organizationId: e.organizationId,
        featureId: feature.id,
        periodStart: e.periodStart,
        periodEnd: await this.periodEnd(e.organizationId, feature.resetPeriod, e.periodStart),
        used: e.used,
      });
      flushed++;
    }
    return { scanned, flushed, skipped };
  }

  private async periodEnd(organizationId: string, resetPeriod: string | null, start: Date): Promise<Date> {
    if (resetPeriod === 'NEVER') return NEVER_END;
    if (resetPeriod === 'BILLING_PERIOD') {
      const end = await this.repo.subscriptionPeriodEnd(organizationId, start);
      if (end) return end;
    }
    return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, start.getUTCDate()));
  }
}
