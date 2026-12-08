/**
 * Data access of the org-provisioning saga step (ADR-0015, BILLING §10). Tenant tables go through the
 * tenant-scoped client of the event's organization; the plan catalog and billing settings are global.
 */
import { BILLING_SETTING_DEFAULTS } from '@nexuscore/contracts';
import type { BillingInterval, SubscriptionStatus } from '@nexuscore/db-billing';

import { createTenantClient } from '../../../database/tenant-client.js';
import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';

export const LIVE_STATUSES: SubscriptionStatus[] = ['TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED'];

export interface DefaultPlan {
  id: string;
  key: string;
  trialDays: number;
  price: { id: string; currency: string; interval: BillingInterval; intervalCount: number };
  enabledFeatureKeys: string[];
}

export class ProvisioningRepository {
  constructor(
    private readonly tx: BillingDbTransaction,
    private readonly organizationId: string,
  ) {}

  private get tenant() {
    return createTenantClient(this.tx, this.organizationId);
  }

  async findAccount() {
    return this.tenant.billingAccount.findUnique({
      where: { organizationId: this.organizationId },
      select: { id: true, entitlementsVersion: true, trialUsedAt: true },
    });
  }

  async createAccount(organizationName: string) {
    return this.tenant.billingAccount.create({
      data: { organizationId: this.organizationId, organizationName },
      select: { id: true, entitlementsVersion: true, trialUsedAt: true },
    });
  }

  async hasLiveSubscription(): Promise<boolean> {
    return (await this.tenant.subscription.count({ where: { status: { in: LIVE_STATUSES } } })) > 0;
  }

  /** `billing.default_plan_key` (billing_settings, default `free`) with its active monthly price. */
  async findDefaultPlan(preferredCurrency: string): Promise<DefaultPlan | null> {
    const setting = await this.tx.billingSetting.findUnique({ where: { key: 'billing.default_plan_key' } });
    const planKey =
      typeof setting?.value === 'string' ? setting.value : BILLING_SETTING_DEFAULTS['billing.default_plan_key'];
    const plan = await this.tx.plan.findFirst({
      where: { key: planKey, isActive: true },
      select: {
        id: true,
        key: true,
        trialDays: true,
        prices: {
          where: { isActive: true, interval: 'MONTH', intervalCount: 1 },
          select: { id: true, currency: true, interval: true, intervalCount: true },
        },
        entitlements: { where: { enabled: true }, select: { feature: { select: { key: true } } } },
      },
    });
    if (!plan) return null;
    const price = plan.prices.find((p) => p.currency === preferredCurrency) ?? plan.prices[0];
    if (!price) return null;
    return {
      id: plan.id,
      key: plan.key,
      trialDays: plan.trialDays,
      price,
      enabledFeatureKeys: plan.entitlements.map((e) => e.feature.key).sort(),
    };
  }

  async startSubscription(input: {
    plan: DefaultPlan;
    status: 'TRIALING' | 'ACTIVE';
    reason: 'trial_started' | 'free_plan_selected';
    now: Date;
    periodEnd: Date;
    trialEndsAt: Date | null;
  }) {
    const db = this.tenant;
    const subscription = await db.subscription.create({
      data: {
        organizationId: this.organizationId,
        planId: input.plan.id,
        planPriceId: input.plan.price.id,
        status: input.status,
        currency: input.plan.price.currency,
        currentPeriodStart: input.now,
        currentPeriodEnd: input.periodEnd,
        trialStartsAt: input.trialEndsAt ? input.now : null,
        trialEndsAt: input.trialEndsAt,
      },
      select: { id: true },
    });
    await db.subscriptionEvent.create({
      data: {
        organizationId: this.organizationId,
        subscriptionId: subscription.id,
        fromStatus: null,
        toStatus: input.status,
        reason: input.reason,
        actorType: 'SYSTEM',
      },
    });
    return subscription;
  }

  /** Bumps the authoritative entitlements version (and records the trial) — returns the new version. */
  async bumpEntitlementsVersion(accountId: string, trialStarted: Date | null): Promise<number> {
    const account = await this.tenant.billingAccount.update({
      where: { id: accountId },
      data: { entitlementsVersion: { increment: 1 }, ...(trialStarted ? { trialUsedAt: trialStarted } : {}) },
      select: { entitlementsVersion: true },
    });
    return account.entitlementsVersion;
  }
}
