/** Plan / price / feature catalog (global, platform-owned; BILLING §6.1). */
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@nexuscore/db-billing';

import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';

export const planCatalogSelect = {
  id: true,
  key: true,
  name: true,
  description: true,
  trialDays: true,
  sortOrder: true,
  isPublic: true,
  isActive: true,
  metadata: true,
  createdAt: true,
  updatedAt: true,
  prices: {
    select: { id: true, currency: true, amountMinor: true, interval: true, intervalCount: true, isActive: true },
    orderBy: { createdAt: 'asc' as const },
  },
  entitlements: {
    select: { enabled: true, limitValue: true, feature: { select: { key: true, name: true, type: true } } },
  },
} as const satisfies Prisma.PlanSelect;

export type PlanCatalogRow = Prisma.PlanGetPayload<{ select: typeof planCatalogSelect }>;

@Injectable()
export class CatalogRepository {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  plans(where: { publicOnly: boolean; includeInactive?: boolean }): Promise<PlanCatalogRow[]> {
    return this.db.plan.findMany({
      where: where.publicOnly
        ? { isPublic: true, isActive: true }
        : where.includeInactive
          ? {}
          : { isActive: true },
      select: planCatalogSelect,
      orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
    });
  }

  features() {
    return this.db.feature.findMany({ orderBy: { key: 'asc' } });
  }

  featureByKey(key: string): Promise<{ id: string; key: string; type: 'BOOLEAN' | 'LIMIT' | 'METERED' } | null> {
    return this.db.feature.findUnique({ where: { key }, select: { id: true, key: true, type: true } });
  }
}
