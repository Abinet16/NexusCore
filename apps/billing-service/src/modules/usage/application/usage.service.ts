/**
 * UsageService (BILLING §6.4): `consume()` records metered usage (Redis hot counter, optional idempotent
 * `usage_records` row) and enforces hard limits; `summary()` / `records()` back the read endpoints.
 * Limits come from EntitlementsService (never from the caller).
 */
import { Inject, Injectable } from '@nestjs/common';
import { REDIS_KEYS, type UsageRecordView, type UsageSummary } from '@nexuscore/contracts';
import { AppException, REDIS_CLIENT, type Redis, UsageMeter } from '@nexuscore/service-kit';

import { EntitlementsService } from '../../entitlements/application/entitlements.service.js';
import { UsageRepository } from '../infrastructure/usage.repository.js';

export interface ConsumeResult {
  used: number;
  limit: number | null;
  /** false when `idempotencyKey` was already applied (nothing added). */
  applied: boolean;
}

export const encodeRecordCursor = (c: { createdAt: Date; id: string }): string =>
  Buffer.from(JSON.stringify({ createdAt: c.createdAt.toISOString(), id: c.id })).toString('base64url');

export function decodeRecordCursor(raw: string): { createdAt: Date; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { createdAt?: string; id?: string };
    const createdAt = new Date(parsed.createdAt ?? '');
    if (!parsed.id || Number.isNaN(createdAt.getTime())) throw new Error('bad cursor');
    return { createdAt, id: parsed.id };
  } catch {
    throw new AppException('VALIDATION_FAILED', 'Invalid cursor.');
  }
}

/** Calendar month after `start` (UTC), used when no subscription period defines the end. */
const nextMonth = (start: Date) => new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));

@Injectable()
export class UsageService {
  private readonly meter: UsageMeter;

  constructor(
    private readonly entitlements: EntitlementsService,
    private readonly repo: UsageRepository,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    this.meter = new UsageMeter(redis);
  }

  async consume(
    organizationId: string,
    meterKey: string,
    quantity: number,
    opts: { idempotencyKey?: string; source?: string } = {},
  ): Promise<ConsumeResult> {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new AppException('VALIDATION_FAILED', 'quantity must be a positive integer.');
    }
    const { snapshot } = await this.entitlements.snapshot(organizationId);
    const feature = snapshot.features[meterKey];
    const periodStartIso = snapshot.meterPeriods[meterKey];
    if (!feature || feature.type !== 'metered' || !periodStartIso) {
      throw new AppException('NOT_FOUND', 'Unknown meter.');
    }
    const limit = feature.enabled ? feature.limit : 0;
    const key = REDIS_KEYS.usageCounter(organizationId, meterKey, periodStartIso);
    const current = Number((await this.redis.get(key)) ?? 0);
    if (feature.hard && limit !== null && current + quantity > limit) {
      throw new AppException('LIMIT_EXCEEDED', `Limit of ${meterKey} reached.`, {
        meta: { feature: meterKey, limit, current },
      });
    }
    let recordId: string | null = null;
    if (opts.idempotencyKey || opts.source) {
      const featureId = (await this.repo.featureIds([meterKey])).get(meterKey)?.id;
      if (!featureId) throw new AppException('NOT_FOUND', 'Unknown meter.');
      recordId = await this.repo.insertRecord({
        organizationId,
        featureId,
        quantity,
        periodStart: new Date(periodStartIso),
        idempotencyKey: opts.idempotencyKey ?? null,
        source: opts.source ?? null,
      });
      if (recordId === null) return { used: current, limit, applied: false };
    }
    try {
      const used = await this.meter.record(organizationId, meterKey, periodStartIso, quantity);
      return { used, limit, applied: true };
    } catch (error) {
      if (recordId) await this.repo.deleteRecord(organizationId, recordId).catch(() => undefined);
      throw error;
    }
  }

  /** Usage of every limit/metered feature: metered = max(Redis, flushed counter) of the period. */
  async summary(
    organizationId: string,
    query: { featureKey?: string; periodStart?: string } = {},
  ): Promise<UsageSummary[]> {
    const { snapshot } = await this.entitlements.snapshot(organizationId);
    const requested = query.periodStart ? new Date(query.periodStart) : null;
    const counters = await this.repo.counters(organizationId, requested ?? undefined);
    const result: UsageSummary[] = [];
    for (const [featureKey, f] of Object.entries(snapshot.features)) {
      if (f.type === 'boolean' || (query.featureKey && query.featureKey !== featureKey)) continue;
      const base = { featureKey, type: f.type, enabled: f.enabled, limit: f.limit };
      if (f.type !== 'metered') {
        result.push({ ...base, used: f.used ?? null, periodStart: null, periodEnd: null });
        continue;
      }
      const currentStart = snapshot.meterPeriods[featureKey];
      const periodStart = requested ? requested.toISOString() : currentStart;
      const counter = counters.find((c) => c.feature.key === featureKey && c.periodStart.toISOString() === periodStart);
      let redisUsed = 0;
      if (periodStart) {
        redisUsed = Number(
          (await this.redis.get(REDIS_KEYS.usageCounter(organizationId, featureKey, periodStart)).catch(() => null)) ??
            0,
        );
      }
      const periodEnd =
        counter?.periodEnd ??
        (periodStart && periodStart !== new Date(0).toISOString() ? nextMonth(new Date(periodStart)) : null);
      result.push({
        ...base,
        used: Math.max(redisUsed, Number(counter?.used ?? 0)),
        periodStart: periodStart ?? null,
        periodEnd: periodEnd?.toISOString() ?? null,
      });
    }
    return result;
  }

  async records(
    organizationId: string,
    q: { featureKey?: string; limit: number; cursor?: string },
  ): Promise<{ items: UsageRecordView[]; nextCursor: string | null }> {
    const rows = await this.repo.records(organizationId, {
      limit: q.limit,
      ...(q.featureKey ? { featureKey: q.featureKey } : {}),
      ...(q.cursor ? { cursor: decodeRecordCursor(q.cursor) } : {}),
    });
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => ({
        id: r.id,
        featureKey: r.featureKey,
        quantity: Number(r.quantity),
        periodStart: r.periodStart.toISOString(),
        occurredAt: r.occurredAt.toISOString(),
        source: r.source,
      })),
      nextCursor: rows.length > q.limit && last ? encodeRecordCursor(last) : null,
    };
  }
}
