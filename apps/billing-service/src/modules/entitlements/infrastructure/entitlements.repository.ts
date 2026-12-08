/**
 * Data access of EntitlementsService (BILLING §6.2) and of the entitlements-version unit of work.
 * Tenant tables through the tenant-scoped client; the plan / feature catalog is global.
 */
import { Inject, Injectable } from '@nestjs/common';
import type { SubscriptionStatus as DbSubscriptionStatus } from '@nexuscore/db-billing';

import { createTenantClient } from '../../../database/tenant-client.js';
import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';
import { optionalLimit, toFeatureType, toResetPeriod, toStatus } from '../../shared/billing-mappers.js';
import type { CatalogFeature, PlanValue } from '../domain/entitlement-resolver.js';

export const LIVE_DB_STATUSES: DbSubscriptionStatus[] = ['TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED'];

export interface ResolvedPlan {
  id: string;
  key: string;
  entitlements: Map<string, PlanValue>;
  hardMeters: string[];
}

const planSelect = {
  id: true,
  key: true,
  metadata: true,
  entitlements: { select: { enabled: true, limitValue: true, feature: { select: { key: true } } } },
} as const;

type PlanRow = {
  id: string;
  key: string;
  metadata: unknown;
  entitlements: { enabled: boolean; limitValue: bigint | null; feature: { key: string } }[];
};

export const hardMetersOf = (metadata: unknown): string[] => {
  const list = (metadata as { hardMeters?: unknown } | null)?.hardMeters;
  return Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : [];
};

const toResolvedPlan = (plan: PlanRow): ResolvedPlan => ({
  id: plan.id,
  key: plan.key,
  hardMeters: hardMetersOf(plan.metadata),
  entitlements: new Map(
    plan.entitlements.map((e) => [e.feature.key, { enabled: e.enabled, limit: optionalLimit(e.limitValue) }]),
  ),
});

@Injectable()
export class EntitlementsRepository {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  private client(tx?: BillingDbTransaction): BillingDbTransaction {
    return tx ?? (this.db as unknown as BillingDbTransaction);
  }

  account(
    organizationId: string,
    tx?: BillingDbTransaction,
  ): Promise<{ id: string; entitlementsVersion: number; closedAt: Date | null } | null> {
    return createTenantClient(this.client(tx), organizationId).billingAccount.findUnique({
      where: { organizationId },
      select: { id: true, entitlementsVersion: true, closedAt: true },
    });
  }

  async liveSubscription(organizationId: string, tx?: BillingDbTransaction) {
    const row = await createTenantClient(this.client(tx), organizationId).subscription.findFirst({
      where: { status: { in: LIVE_DB_STATUSES } },
      select: {
        id: true,
        status: true,
        currentPeriodStart: true,
        currentPeriodEnd: true,
        trialEndsAt: true,
        cancelAtPeriodEnd: true,
        plan: { select: planSelect },
      },
    });
    if (!row) return null;
    return { ...row, status: toStatus(row.status), plan: toResolvedPlan(row.plan as PlanRow) };
  }

  async planByKey(key: string, tx?: BillingDbTransaction): Promise<ResolvedPlan | null> {
    const plan = await this.client(tx).plan.findUnique({ where: { key }, select: planSelect });
    return plan ? toResolvedPlan(plan as PlanRow) : null;
  }

  async planById(id: string, tx?: BillingDbTransaction): Promise<ResolvedPlan | null> {
    const plan = await this.client(tx).plan.findUnique({ where: { id }, select: planSelect });
    return plan ? toResolvedPlan(plan as PlanRow) : null;
  }

  async catalog(tx?: BillingDbTransaction): Promise<CatalogFeature[]> {
    const rows = await this.client(tx).feature.findMany({
      select: { key: true, type: true, resetPeriod: true },
      orderBy: { key: 'asc' },
    });
    return rows.map((f) => ({ key: f.key, type: toFeatureType(f.type), resetPeriod: toResetPeriod(f.resetPeriod) }));
  }

  async overrides(organizationId: string, tx?: BillingDbTransaction) {
    const rows = await createTenantClient(this.client(tx), organizationId).organizationEntitlementOverride.findMany({
      select: { enabled: true, limitValue: true, expiresAt: true, feature: { select: { key: true } } },
    });
    return rows.map((o) => ({
      featureKey: o.feature.key,
      enabled: o.enabled,
      limit: optionalLimit(o.limitValue),
      expiresAt: o.expiresAt,
    }));
  }

  /** Row lock on the org's billing account (serialises entitlement changes per org); null = not provisioned. */
  async lockAccount(tx: BillingDbTransaction, organizationId: string): Promise<{ id: string; version: number } | null> {
    const rows = await tx.$queryRaw<{ id: string; entitlements_version: number }[]>`
      SELECT id, entitlements_version FROM billing_accounts WHERE organization_id = ${organizationId}::uuid FOR UPDATE`;
    const row = rows[0];
    return row ? { id: row.id, version: row.entitlements_version } : null;
  }

  async bumpVersion(tx: BillingDbTransaction, organizationId: string): Promise<number> {
    const account = await createTenantClient(tx, organizationId).billingAccount.update({
      where: { organizationId },
      data: { entitlementsVersion: { increment: 1 } },
      select: { entitlementsVersion: true },
    });
    return account.entitlementsVersion;
  }

  /** Organizations whose entitlements derive from the plan (live subscription on it; or none when it is the fallback plan). */
  async organizationsUsingPlan(tx: BillingDbTransaction, planId: string, isFallbackPlan: boolean): Promise<string[]> {
    const rows = await tx.$queryRaw<{ organization_id: string }[]>`
      SELECT a.organization_id FROM billing_accounts a
      WHERE a.closed_at IS NULL AND (
        EXISTS (SELECT 1 FROM subscriptions s WHERE s.organization_id = a.organization_id
                AND s.plan_id = ${planId}::uuid
                AND s.status IN ('TRIALING','ACTIVE','PAST_DUE','SUSPENDED'))
        OR (${isFallbackPlan} AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.organization_id = a.organization_id
                AND s.status IN ('TRIALING','ACTIVE','PAST_DUE','SUSPENDED'))))
      ORDER BY a.organization_id`;
    return rows.map((r) => r.organization_id);
  }

  /** Bumps the version of many accounts at once; returns orgId → new version. */
  async bumpMany(tx: BillingDbTransaction, organizationIds: string[]): Promise<Map<string, number>> {
    if (organizationIds.length === 0) return new Map();
    const rows = await tx.$queryRaw<{ organization_id: string; entitlements_version: number }[]>`
      UPDATE billing_accounts SET entitlements_version = entitlements_version + 1, updated_at = now()
      WHERE organization_id = ANY(${organizationIds}::uuid[])
      RETURNING organization_id, entitlements_version`;
    return new Map(rows.map((r) => [r.organization_id, r.entitlements_version]));
  }
}
