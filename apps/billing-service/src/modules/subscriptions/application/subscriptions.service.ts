/**
 * SubscriptionsService — customer subscription operations of Phase 5 (API-CONTRACTS §6.9; BILLING §3, §7):
 * current subscription, history, trial start, cancel / resume and plan changes that need NO payment.
 * Anything that needs money (new paid subscription, upgrade, conversion of a trial to another paid plan,
 * paying past-due) answers 422 BUSINESS_RULE_VIOLATION `meta.rule = payment_required` — checkout and
 * proration arrive with Phase 6 (BILLING §5.1: a paid subscription is only created on successful payment).
 * Every change runs in an EntitlementChangeService unit of work (account lock, version bump, events, audit).
 */
import { Injectable } from '@nestjs/common';
import {
  BILLING_RULES,
  type CancelSubscriptionRequest,
  type ChangePlanResponse,
  type EntitlementSnapshot,
  type SubscriptionEventView,
  type SubscriptionView,
} from '@nexuscore/contracts';
import { AppException, paginated, type PaginatedResult } from '@nexuscore/service-kit';

import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { AccountProvisioningService } from '../../accounts/application/account-provisioning.service.js';
import { CoreDirectoryAdapter } from '../../accounts/infrastructure/core-directory.adapter.js';
import { EntitlementChangeService } from '../../entitlements/application/entitlement-change.service.js';
import { EntitlementsService } from '../../entitlements/application/entitlements.service.js';
import { EntitlementsRepository } from '../../entitlements/infrastructure/entitlements.repository.js';
import { type BillingActor, requestAudit } from '../../shared/billing-actor.js';
import { toStatus } from '../../shared/billing-mappers.js';
import { addDays, addInterval } from '../domain/periods.js';
import {
  type PriceWithPlan,
  type SubscriptionRecord,
  SubscriptionsRepository,
} from '../infrastructure/subscriptions.repository.js';
import { SubscriptionTransitions } from './subscription-transitions.service.js';
import { toSubscriptionEventView, toSubscriptionView } from './subscription-view.js';

const rule = (rule: string, message: string, meta: Record<string, string | number | boolean | null> = {}) =>
  new AppException('BUSINESS_RULE_VIOLATION', message, { meta: { rule, ...meta } });

export const paymentRequired = (price: PriceWithPlan, trialAvailable: boolean) =>
  rule(BILLING_RULES.PAYMENT_REQUIRED, 'This change requires a payment. Online checkout is not available yet.', {
    planPriceId: price.id,
    planKey: price.plan.key,
    amountMinor: Number(price.amountMinor),
    currency: price.currency,
    trialAvailable,
  });

/** Price per day in minor units (comparison of upgrades / downgrades across intervals). */
const pricePerDay = (p: { amountMinor: bigint; interval: string; intervalCount: number }) =>
  Number(p.amountMinor) / ((p.interval === 'YEAR' ? 365 : 30) * p.intervalCount);

@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly subscriptions: SubscriptionsRepository,
    private readonly transitions: SubscriptionTransitions,
    private readonly change: EntitlementChangeService,
    private readonly entitlements: EntitlementsService,
    private readonly entitlementRows: EntitlementsRepository,
    private readonly provisioning: AccountProvisioningService,
    private readonly core: CoreDirectoryAdapter,
  ) {}

  async current(organizationId: string): Promise<SubscriptionView | null> {
    const live = await this.subscriptions.live(organizationId);
    return live ? toSubscriptionView(live) : null;
  }

  async history(
    organizationId: string,
    page: number,
    pageSize: number,
  ): Promise<PaginatedResult<SubscriptionEventView>> {
    const { rows, total } = await this.subscriptions.history(organizationId, page, pageSize);
    return paginated(rows.map(toSubscriptionEventView), {
      type: 'page',
      page,
      pageSize,
      totalItems: total,
      totalPages: Math.ceil(total / pageSize),
    });
  }

  /** Lazily provisions the billing account when the saga has not run yet (name from core). */
  async ensureProvisioned(organizationId: string): Promise<void> {
    if (await this.entitlementRows.account(organizationId)) return;
    const org = await this.core.organization(organizationId);
    await this.provisioning.ensure(organizationId, org.name, { type: 'system' });
  }

  private async customerPrice(planPriceId: string): Promise<PriceWithPlan> {
    const price = await this.subscriptions.priceWithPlan(planPriceId);
    if (!price || !price.isActive || !price.plan.isActive || !price.plan.isPublic)
      throw rule(BILLING_RULES.PRICE_NOT_AVAILABLE, 'This price is not available.', { planPriceId });
    return price;
  }

  async startTrial(organizationId: string, planPriceId: string, actor: BillingActor): Promise<SubscriptionView> {
    const price = await this.customerPrice(planPriceId);
    if (price.plan.trialDays <= 0 || price.amountMinor === 0n)
      throw rule(BILLING_RULES.TRIAL_NOT_AVAILABLE, 'This plan has no trial.', { planKey: price.plan.key });
    await this.ensureProvisioned(organizationId);
    const { result } = await this.change.run(organizationId, actor, async (tx) => {
      if (await this.subscriptions.trialUsed(tx, organizationId))
        throw rule(BILLING_RULES.TRIAL_ALREADY_USED, 'This organization has already used its trial.');
      const live = await this.subscriptions.live(organizationId, tx);
      if (live && live.planPrice.amountMinor > 0n)
        throw rule(BILLING_RULES.PAID_SUBSCRIPTION_LIVE, 'A trial can only replace a free subscription.');
      if (live)
        await this.transitions.apply(tx, live, {
          to: 'cancelled',
          reason: 'plan_changed',
          actor,
          patch: { cancellationReason: 'replaced_by_trial' },
        });
      const now = new Date();
      const trialEndsAt = addDays(now, price.plan.trialDays);
      const created = await this.transitions.create(tx, organizationId, {
        price,
        status: 'trialing',
        reason: 'trial_started',
        actor,
        currentPeriodStart: now,
        currentPeriodEnd: trialEndsAt,
        trialEndsAt,
        ...(live ? { metadata: { replacedSubscriptionId: live.id, fromPlanKey: live.plan.key } } : {}),
      });
      await this.subscriptions.markTrialUsed(tx, organizationId, now);
      await requestAudit(tx, {
        organizationId,
        actor,
        action: 'billing.trial_started',
        resourceType: 'subscription',
        resourceId: created.id,
        metadata: { planKey: price.plan.key, trialEndsAt: trialEndsAt.toISOString() },
      });
      return created;
    });
    return toSubscriptionView(result);
  }

  async changePlan(organizationId: string, planPriceId: string, actor: BillingActor): Promise<ChangePlanResponse> {
    const price = await this.customerPrice(planPriceId);
    await this.ensureProvisioned(organizationId);
    const before = await this.subscriptions.live(organizationId);
    const targetFree = price.amountMinor === 0n;
    // downgrade validation against core's gauges BEFORE the unit of work (core unreachable → 503)
    if (before?.planPriceId === price.id) throw rule(BILLING_RULES.SAME_PLAN, 'This is already the current plan.');
    if (
      targetFree ||
      (before && before.planPrice.amountMinor > 0n && pricePerDay(price) < pricePerDay(before.planPrice))
    )
      await this.assertWithinTargetLimits(organizationId, price.plan.id);

    const { result } = await this.change.run(organizationId, actor, async (tx) => {
      const live = await this.subscriptions.live(organizationId, tx);
      const trialAvailable = price.plan.trialDays > 0 && !(await this.subscriptions.trialUsed(tx, organizationId));
      if (!live) {
        if (!targetFree) throw paymentRequired(price, trialAvailable);
        const now = new Date();
        const created = await this.transitions.create(tx, organizationId, {
          price,
          status: 'active',
          reason: 'free_plan_selected',
          actor,
          currentPeriodStart: now,
          currentPeriodEnd: addInterval(now, price.interval, price.intervalCount),
        });
        return { subscription: created, effective: 'immediate' as const };
      }
      if (live.planPriceId === price.id) throw rule(BILLING_RULES.SAME_PLAN, 'This is already the current plan.');
      const status = toStatus(live.status);
      if (status === 'past_due' || status === 'suspended') throw paymentRequired(price, false);
      const currentFree = live.planPrice.amountMinor === 0n;

      if (status === 'trialing') {
        if (!targetFree) throw paymentRequired(price, false);
        return {
          subscription: await this.switchNow(tx, live, price, actor, 'active', 'free_plan_selected'),
          effective: 'immediate' as const,
        };
      }
      // active
      if (currentFree && targetFree)
        return {
          subscription: await this.switchNow(tx, live, price, actor, 'active', 'plan_changed'),
          effective: 'immediate' as const,
        };
      if (currentFree) throw paymentRequired(price, trialAvailable);
      if (targetFree || (price.currency === live.currency && pricePerDay(price) < pricePerDay(live.planPrice)))
        return { subscription: await this.scheduleDowngrade(tx, live, price, actor), effective: 'period_end' as const };
      throw paymentRequired(price, false); // upgrade / interval or currency change → proration invoice (Phase 6)
    });
    return {
      subscription: toSubscriptionView(result.subscription),
      effective: result.effective,
      invoice: null,
      checkoutUrl: null,
    };
  }

  private async switchNow(
    tx: BillingDbTransaction,
    live: SubscriptionRecord,
    price: PriceWithPlan,
    actor: BillingActor,
    to: 'active',
    reason: 'free_plan_selected' | 'plan_changed',
  ): Promise<SubscriptionRecord> {
    const now = new Date();
    return this.transitions.apply(tx, live, {
      to,
      reason,
      actor,
      patch: {
        planId: price.plan.id,
        planPriceId: price.id,
        currency: price.currency,
        currentPeriodStart: now,
        currentPeriodEnd: addInterval(now, price.interval, price.intervalCount),
        ...(live.status === 'TRIALING' ? { trialEndsAt: now } : {}),
        scheduledPlanPriceId: null,
        scheduledChangeAt: null,
        cancelAtPeriodEnd: false,
      },
      planChange: { fromPlanKey: live.plan.key, toPlanKey: price.plan.key, effective: 'immediate' },
    });
  }

  private scheduleDowngrade(
    tx: BillingDbTransaction,
    live: SubscriptionRecord,
    price: PriceWithPlan,
    actor: BillingActor,
  ) {
    return this.transitions.update(
      tx,
      live,
      { scheduledPlanPriceId: price.id, scheduledChangeAt: live.currentPeriodEnd, cancelAtPeriodEnd: false },
      {
        actor,
        action: 'billing.plan_change_scheduled',
        metadata: {
          before: { planKey: live.plan.key },
          after: { planKey: price.plan.key },
          effectiveAt: live.currentPeriodEnd.toISOString(),
        },
      },
    );
  }

  /** 422 `over_limit` when a gauge measured in core exceeds the target plan's limit (BILLING §6.3). */
  private async assertWithinTargetLimits(organizationId: string, planId: string): Promise<void> {
    const target = await this.entitlements.snapshotForPlan(organizationId, planId);
    if (!target) return;
    const gauges = await this.core.usageGauges(organizationId);
    for (const [featureKey, used] of Object.entries(gauges)) {
      const feature: EntitlementSnapshot['features'][string] | undefined = target.features[featureKey];
      if (!feature || feature.type !== 'limit') continue;
      const limit = feature.enabled ? feature.limit : 0;
      if (limit !== null && used > limit)
        throw rule(BILLING_RULES.OVER_LIMIT, `Current usage of ${featureKey} exceeds the target plan's limit.`, {
          feature: featureKey,
          limit,
          current: used,
        });
    }
  }

  async cancel(
    organizationId: string,
    input: CancelSubscriptionRequest,
    actor: BillingActor,
  ): Promise<SubscriptionView> {
    const { result } = await this.change.run(organizationId, actor, async (tx) => {
      const live = await this.subscriptions.live(organizationId, tx);
      if (!live) throw rule(BILLING_RULES.NO_LIVE_SUBSCRIPTION, 'There is no subscription to cancel.');
      const status = toStatus(live.status);
      if (input.atPeriodEnd) {
        if (status !== 'active' && status !== 'trialing')
          throw rule(
            BILLING_RULES.NOT_CANCELLABLE_AT_PERIOD_END,
            'Only active or trialing subscriptions can be cancelled at period end.',
            { status },
          );
        if (live.cancelAtPeriodEnd) return live;
        return this.transitions.update(
          tx,
          live,
          {
            cancelAtPeriodEnd: true,
            cancellationReason: input.reason ?? null,
            scheduledPlanPriceId: null,
            scheduledChangeAt: null,
          },
          {
            actor,
            action: 'billing.subscription_cancelled',
            metadata: {
              atPeriodEnd: true,
              effectiveAt: (live.trialEndsAt && status === 'trialing'
                ? live.trialEndsAt
                : live.currentPeriodEnd
              ).toISOString(),
              ...(input.reason ? { reason: input.reason } : {}),
            },
          },
        );
      }
      const cancelled = await this.transitions.apply(tx, live, {
        to: 'cancelled',
        reason: actor.type === 'platform_admin' ? 'cancelled_by_admin' : 'cancelled_by_customer',
        actor,
        patch: { cancellationReason: input.reason ?? null },
      });
      await requestAudit(tx, {
        organizationId,
        actor,
        action: 'billing.subscription_cancelled',
        resourceType: 'subscription',
        resourceId: live.id,
        metadata: { atPeriodEnd: false, ...(input.reason ? { reason: input.reason } : {}) },
      });
      return cancelled;
    });
    return toSubscriptionView(result);
  }

  async resume(organizationId: string, actor: BillingActor): Promise<SubscriptionView> {
    const { result } = await this.change.run(organizationId, actor, async (tx) => {
      const live = await this.subscriptions.live(organizationId, tx);
      if (!live || !live.cancelAtPeriodEnd)
        throw rule(BILLING_RULES.NOTHING_TO_RESUME, 'The subscription is not scheduled for cancellation.');
      return this.transitions.update(
        tx,
        live,
        { cancelAtPeriodEnd: false, cancellationReason: null },
        { actor, action: 'billing.subscription_resumed', metadata: {} },
      );
    });
    return toSubscriptionView(result);
  }

  /** Platform admin: manual transition (state machine enforced; API-CONTRACTS §6.16). */
  async adminTransition(
    subscriptionId: string,
    input: {
      to: SubscriptionView['status'];
      reason: Parameters<SubscriptionTransitions['apply']>[2]['reason'];
      note?: string;
    },
    actor: BillingActor,
  ): Promise<SubscriptionView> {
    const owner = await this.subscriptions.organizationOf(subscriptionId);
    if (!owner) throw new AppException('NOT_FOUND', 'Subscription not found.');
    const { result } = await this.change.run(owner.organizationId, actor, async (tx) => {
      const current = await this.subscriptions.byId(owner.organizationId, subscriptionId, tx);
      if (!current) throw new AppException('NOT_FOUND', 'Subscription not found.');
      return this.transitions.apply(tx, current, {
        to: input.to,
        reason: input.reason,
        actor,
        ...(input.to === 'cancelled' && input.note ? { patch: { cancellationReason: input.note } } : {}),
        metadata: { manual: true, ...(input.note ? { note: input.note } : {}) },
      });
    });
    return toSubscriptionView(result);
  }
}
