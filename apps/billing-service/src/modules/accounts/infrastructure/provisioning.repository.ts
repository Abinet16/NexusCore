/**
 * Data access of billing-account provisioning (ADR-0015, BILLING §11): the org-provisioning saga step,
 * the `ensure` internal API and the provisioning-scan repair job. Tenant tables go through the tenant-scoped
 * client of the organization; the plan catalog is global.
 */
import { Inject, Injectable } from '@nestjs/common';

import { createTenantClient } from '../../../database/tenant-client.js';
import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';
import {
  type PriceWithPlan,
  priceWithPlanSelect,
} from '../../subscriptions/infrastructure/subscriptions.repository.js';

const accountSelect = { id: true, entitlementsVersion: true, trialUsedAt: true, closedAt: true } as const;

export interface AccountRow {
  id: string;
  entitlementsVersion: number;
  trialUsedAt: Date | null;
  closedAt: Date | null;
}

@Injectable()
export class ProvisioningRepository {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  findAccount(tx: BillingDbTransaction, organizationId: string): Promise<AccountRow | null> {
    return createTenantClient(tx, organizationId).billingAccount.findUnique({
      where: { organizationId },
      select: accountSelect,
    });
  }

  createAccount(tx: BillingDbTransaction, organizationId: string, organizationName: string): Promise<AccountRow> {
    return createTenantClient(tx, organizationId).billingAccount.create({
      data: { organizationId, organizationName },
      select: accountSelect,
    });
  }

  /** Active monthly price of an active plan, preferring `currency` (BILLING §1.6: USD default). */
  async monthlyPrice(tx: BillingDbTransaction, planKey: string, currency: string): Promise<PriceWithPlan | null> {
    const prices = await tx.planPrice.findMany({
      where: { isActive: true, interval: 'MONTH', intervalCount: 1, plan: { key: planKey, isActive: true } },
      select: priceWithPlanSelect,
      orderBy: { createdAt: 'asc' },
    });
    return prices.find((p) => p.currency === currency) ?? prices[0] ?? null;
  }

  /** Mirror of the organization name (organization.updated consumer, ensure). */
  async renameAccount(tx: BillingDbTransaction, organizationId: string, organizationName: string) {
    await createTenantClient(tx, organizationId).billingAccount.update({
      where: { organizationId },
      data: { organizationName },
    });
  }

  accountVersion(organizationId: string): Promise<{ entitlementsVersion: number } | null> {
    return this.db.billingAccount.findUnique({
      where: { organizationId },
      select: { entitlementsVersion: true },
    });
  }
}
