/** organization_entitlement_overrides data access (BILLING §6.2; admin API-CONTRACTS §6.16 (B)). */
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@nexuscore/db-billing';

import { createTenantClient } from '../../../database/tenant-client.js';
import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';

const overrideSelect = {
  id: true,
  enabled: true,
  limitValue: true,
  reason: true,
  expiresAt: true,
  createdById: true,
  updatedAt: true,
  feature: { select: { key: true } },
} as const satisfies Prisma.OrganizationEntitlementOverrideSelect;

export type OverrideRow = Prisma.OrganizationEntitlementOverrideGetPayload<{ select: typeof overrideSelect }>;

@Injectable()
export class OverridesRepository {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  list(organizationId: string): Promise<OverrideRow[]> {
    return createTenantClient(
      this.db as unknown as BillingDbTransaction,
      organizationId,
    ).organizationEntitlementOverride.findMany({
      select: overrideSelect,
      orderBy: { createdAt: 'asc' },
    });
  }

  find(tx: BillingDbTransaction, organizationId: string, featureId: string): Promise<OverrideRow | null> {
    return createTenantClient(tx, organizationId).organizationEntitlementOverride.findUnique({
      where: { organizationId_featureId: { organizationId, featureId } },
      select: overrideSelect,
    });
  }

  upsert(
    tx: BillingDbTransaction,
    organizationId: string,
    featureId: string,
    data: { enabled: boolean; limitValue: bigint | null; reason: string; expiresAt: Date | null; createdById: string },
  ): Promise<OverrideRow> {
    return createTenantClient(tx, organizationId).organizationEntitlementOverride.upsert({
      where: { organizationId_featureId: { organizationId, featureId } },
      create: { organizationId, featureId, ...data },
      update: data,
      select: overrideSelect,
    });
  }

  async delete(tx: BillingDbTransaction, organizationId: string, featureId: string): Promise<boolean> {
    const { count } = await createTenantClient(tx, organizationId).organizationEntitlementOverride.deleteMany({
      where: { featureId },
    });
    return count > 0;
  }

  /** Expired overrides across tenants (worker scan). */
  async expired(now: Date, limit: number) {
    const rows = await this.db.organizationEntitlementOverride.findMany({
      where: { expiresAt: { lte: now } },
      select: { id: true, organizationId: true, expiresAt: true, feature: { select: { key: true } } },
      orderBy: { expiresAt: 'asc' },
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      organizationId: r.organizationId,
      expiresAt: r.expiresAt,
      featureKey: r.feature.key,
    }));
  }

  async deleteIfExpired(tx: BillingDbTransaction, organizationId: string, id: string, now: Date): Promise<boolean> {
    const { count } = await createTenantClient(tx, organizationId).organizationEntitlementOverride.deleteMany({
      where: { id, expiresAt: { lte: now } },
    });
    return count > 0;
  }
}
