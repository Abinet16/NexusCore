/** Data access of UsageService / UsageFlushService (BILLING §6.4): `usage_records` and `usage_counters`. */
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@nexuscore/db-billing';

import { createTenantClient } from '../../../database/tenant-client.js';
import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';

export interface UsageRecordRow {
  id: string;
  quantity: bigint;
  periodStart: Date;
  occurredAt: Date;
  createdAt: Date;
  source: string | null;
  featureKey: string;
}

export interface RecordCursor {
  createdAt: Date;
  id: string;
}

@Injectable()
export class UsageRepository {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  private tenant(organizationId: string) {
    return createTenantClient(this.db as unknown as BillingDbTransaction, organizationId);
  }

  /** Feature id by key (global catalog). */
  async featureIds(keys: readonly string[]): Promise<Map<string, { id: string; resetPeriod: string | null }>> {
    const rows = await this.db.feature.findMany({
      where: { key: { in: [...keys] } },
      select: { id: true, key: true, resetPeriod: true },
    });
    return new Map(rows.map((r) => [r.key, { id: r.id, resetPeriod: r.resetPeriod }]));
  }

  async accountsExisting(organizationIds: readonly string[]): Promise<Set<string>> {
    const rows = await this.db.billingAccount.findMany({
      where: { organizationId: { in: [...organizationIds] } },
      select: { organizationId: true },
    });
    return new Set(rows.map((r) => r.organizationId));
  }

  /** Inserts the audit row; returns false when the idempotency key was already used (P2002). */
  async insertRecord(input: {
    organizationId: string;
    featureId: string;
    quantity: number;
    periodStart: Date;
    idempotencyKey: string | null;
    source: string | null;
  }): Promise<string | null> {
    try {
      const row = await this.tenant(input.organizationId).usageRecord.create({
        data: {
          organizationId: input.organizationId,
          featureId: input.featureId,
          quantity: BigInt(input.quantity),
          periodStart: input.periodStart,
          idempotencyKey: input.idempotencyKey,
          source: input.source,
        },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return null;
      throw error;
    }
  }

  async deleteRecord(organizationId: string, id: string): Promise<void> {
    await this.tenant(organizationId).usageRecord.deleteMany({ where: { id } });
  }

  async counters(organizationId: string, periodStart?: Date) {
    return this.tenant(organizationId).usageCounter.findMany({
      where: periodStart ? { periodStart } : {},
      select: { periodStart: true, periodEnd: true, used: true, feature: { select: { key: true } } },
      orderBy: { periodStart: 'desc' },
    });
  }

  /** Period end of the live/any subscription whose period started at `periodStart` (billing-period meters). */
  async subscriptionPeriodEnd(organizationId: string, periodStart: Date): Promise<Date | null> {
    const row = await this.tenant(organizationId).subscription.findFirst({
      where: { currentPeriodStart: periodStart },
      select: { currentPeriodEnd: true },
    });
    return row?.currentPeriodEnd ?? null;
  }

  /** Monotonic absolute write: re-flushing the same Redis total is a no-op (idempotent). */
  async raiseCounter(input: {
    organizationId: string;
    featureId: string;
    periodStart: Date;
    periodEnd: Date;
    used: bigint;
  }): Promise<void> {
    const client = this.tenant(input.organizationId);
    const where = {
      organizationId_featureId_periodStart: {
        organizationId: input.organizationId,
        featureId: input.featureId,
        periodStart: input.periodStart,
      },
    };
    await client.usageCounter.upsert({
      where,
      create: { ...input },
      update: {},
    });
    await client.usageCounter.updateMany({
      where: {
        organizationId: input.organizationId,
        featureId: input.featureId,
        periodStart: input.periodStart,
        used: { lt: input.used },
      },
      data: { used: input.used },
    });
  }

  async records(
    organizationId: string,
    opts: { featureKey?: string; limit: number; cursor?: RecordCursor },
  ): Promise<UsageRecordRow[]> {
    const rows = await this.tenant(organizationId).usageRecord.findMany({
      where: {
        ...(opts.featureKey ? { feature: { key: opts.featureKey } } : {}),
        ...(opts.cursor
          ? {
              OR: [
                { createdAt: { lt: opts.cursor.createdAt } },
                { createdAt: opts.cursor.createdAt, id: { lt: opts.cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: opts.limit + 1,
      select: {
        id: true,
        quantity: true,
        periodStart: true,
        occurredAt: true,
        createdAt: true,
        source: true,
        feature: { select: { key: true } },
      },
    });
    return rows.map(({ feature, ...r }) => ({ ...r, featureKey: feature.key }));
  }
}
