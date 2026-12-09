/** Write side of the plan / price / plan-entitlement catalog (global tables; callers own the transaction). */
import { Injectable } from '@nestjs/common';
import type { PlanPrice, Prisma } from '@nexuscore/db-billing';

import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import type { ResolvedEntitlement } from '../domain/plan-entitlements.js';
import { type PlanCatalogRow, planCatalogSelect } from './catalog.repository.js';

@Injectable()
export class CatalogAdminRepository {
  planById(tx: BillingDbTransaction, id: string): Promise<PlanCatalogRow | null> {
    return tx.plan.findUnique({ where: { id }, select: planCatalogSelect });
  }

  planByKey(tx: BillingDbTransaction, key: string): Promise<{ id: string } | null> {
    return tx.plan.findUnique({ where: { key }, select: { id: true } });
  }

  createPlan(tx: BillingDbTransaction, data: Prisma.PlanCreateInput): Promise<{ id: string }> {
    return tx.plan.create({ data, select: { id: true } });
  }

  updatePlan(tx: BillingDbTransaction, id: string, data: Prisma.PlanUpdateInput): Promise<{ id: string }> {
    return tx.plan.update({ where: { id }, data, select: { id: true } });
  }

  features(tx: BillingDbTransaction) {
    return tx.feature.findMany({ select: { id: true, key: true, type: true } });
  }

  async replaceEntitlements(tx: BillingDbTransaction, planId: string, rows: ResolvedEntitlement[]): Promise<void> {
    await tx.planEntitlement.deleteMany({ where: { planId, featureId: { notIn: rows.map((r) => r.featureId) } } });
    for (const r of rows)
      await tx.planEntitlement.upsert({
        where: { planId_featureId: { planId, featureId: r.featureId } },
        create: { planId, featureId: r.featureId, enabled: r.enabled, limitValue: r.limitValue },
        update: { enabled: r.enabled, limitValue: r.limitValue },
      });
  }

  /** Deactivates the active price of the same kind (the partial unique index allows one). */
  deactivateActiveKind(
    tx: BillingDbTransaction,
    planId: string,
    kind: { currency: string; interval: 'MONTH' | 'YEAR'; intervalCount: number },
  ) {
    return tx.planPrice.updateMany({ where: { planId, ...kind, isActive: true }, data: { isActive: false } });
  }

  createPrice(tx: BillingDbTransaction, data: Prisma.PlanPriceUncheckedCreateInput): Promise<PlanPrice> {
    return tx.planPrice.create({ data });
  }

  priceById(tx: BillingDbTransaction, id: string): Promise<PlanPrice | null> {
    return tx.planPrice.findUnique({ where: { id } });
  }

  deactivatePrice(tx: BillingDbTransaction, id: string): Promise<PlanPrice> {
    return tx.planPrice.update({ where: { id }, data: { isActive: false } });
  }
}
