/**
 * EntitlementsService — source of truth of an organization's entitlements (BILLING §6.2, §6.3).
 * Unknown organizations (provisioning not finished) get the fallback-plan snapshot at version 0
 * (`accountProvisioned: false`, `source: fallback_plan`), so core never blocks on the saga.
 */
import { Injectable } from '@nestjs/common';
import type { EntitlementSnapshot, EntitlementSnapshotResponse } from '@nexuscore/contracts';

import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BillingSettingsRepository } from '../../settings/infrastructure/billing-settings.repository.js';
import { enabledKeys, resolveEntitlements } from '../domain/entitlement-resolver.js';
import { EntitlementsRepository, type ResolvedPlan } from '../infrastructure/entitlements.repository.js';

const EMPTY_PLAN = (key: string): ResolvedPlan => ({ id: '', key, entitlements: new Map(), hardMeters: [] });

@Injectable()
export class EntitlementsService {
  constructor(
    private readonly repo: EntitlementsRepository,
    private readonly settings: BillingSettingsRepository,
  ) {}

  async snapshot(
    organizationId: string,
    tx?: BillingDbTransaction,
    now = new Date(),
  ): Promise<EntitlementSnapshotResponse> {
    const [account, subscription, catalog, overrides, settings] = await Promise.all([
      this.repo.account(organizationId, tx),
      this.repo.liveSubscription(organizationId, tx),
      this.repo.catalog(tx),
      this.repo.overrides(organizationId, tx),
      this.settings.read(tx),
    ]);
    const plan =
      subscription?.plan ??
      (await this.repo.planByKey(settings.fallbackPlanKey, tx)) ??
      EMPTY_PLAN(settings.fallbackPlanKey);
    const snapshot = resolveEntitlements({
      organizationId,
      version: account?.entitlementsVersion ?? 0,
      now,
      catalog,
      plan,
      source: subscription ? 'subscription' : 'fallback_plan',
      subscription: subscription
        ? { status: subscription.status, currentPeriodStart: subscription.currentPeriodStart }
        : null,
      overrides: account ? overrides : [],
    });
    return {
      snapshot,
      subscription: subscription
        ? {
            id: subscription.id,
            status: subscription.status,
            planKey: subscription.plan.key,
            currentPeriodEnd: subscription.currentPeriodEnd.toISOString(),
            trialEndsAt: subscription.trialEndsAt?.toISOString() ?? null,
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
          }
        : null,
      accountProvisioned: account !== null,
    };
  }

  /** Enabled feature keys right now (inside a unit of work: before / after a change). */
  async enabledFeatureKeys(tx: BillingDbTransaction, organizationId: string): Promise<Set<string>> {
    return enabledKeys((await this.snapshot(organizationId, tx)).snapshot);
  }

  /** Snapshot of what the org WOULD get on `plan` (downgrade validation, plan change previews). */
  async snapshotForPlan(
    organizationId: string,
    planId: string,
    tx?: BillingDbTransaction,
  ): Promise<EntitlementSnapshot | null> {
    const [plan, catalog, overrides] = await Promise.all([
      this.repo.planById(planId, tx),
      this.repo.catalog(tx),
      this.repo.overrides(organizationId, tx),
    ]);
    if (!plan) return null;
    return resolveEntitlements({
      organizationId,
      version: 0,
      now: new Date(),
      catalog,
      plan,
      source: 'subscription',
      subscription: null,
      overrides,
    });
  }
}
