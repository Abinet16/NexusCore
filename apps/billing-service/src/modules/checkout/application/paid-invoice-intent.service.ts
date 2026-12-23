/**
 * PaidInvoiceIntentService — what a fully paid invoice does to the subscription, inside the same transaction
 * as the payment / invoice update (PaymentsService.applyResult), under the EntitlementChangeService unit of
 * work (account lock, entitlements version bump, events, audit):
 *
 *   intent new_subscription  free / trial / no subscription → active on the paid plan (new period from now)
 *   intent upgrade           plan switches now (period kept, or restarted for an interval change)
 *   intent renewal           period rolled to the invoice period (+ scheduled downgrade applied); past_due /
 *                            suspended → active
 *   no intent + subscription past_due / suspended → active (`payment_succeeded`): renewal paid
 *
 * A stale intent (subscription changed since checkout started) is audited and skipped; the payment stays.
 */
import { Injectable } from '@nestjs/common';
import type { Invoice } from '@nexuscore/db-billing';

import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { EntitlementChangeService } from '../../entitlements/application/entitlement-change.service.js';
import { type BillingActor, requestAudit } from '../../shared/billing-actor.js';
import { toStatus } from '../../shared/billing-mappers.js';
import { SubscriptionTransitions } from '../../subscriptions/application/subscription-transitions.service.js';
import { addInterval } from '../../subscriptions/domain/periods.js';
import { SubscriptionsRepository } from '../../subscriptions/infrastructure/subscriptions.repository.js';
import { parseIntent } from '../domain/checkout-intent.js';

@Injectable()
export class PaidInvoiceIntentService {
  constructor(
    private readonly change: EntitlementChangeService,
    private readonly subscriptions: SubscriptionsRepository,
    private readonly transitions: SubscriptionTransitions,
  ) {}

  /** @returns the new entitlements version when something changed (caller publishes `ent:ver` after commit). */
  async apply(
    tx: BillingDbTransaction,
    organizationId: string,
    invoice: Pick<Invoice, 'id' | 'subscriptionId' | 'metadata'>,
    actor: BillingActor,
    now: Date,
  ): Promise<number | undefined> {
    const intent = parseIntent(invoice.metadata);
    if (!intent) {
      if (!invoice.subscriptionId) return undefined;
      const sub = await this.subscriptions.byId(organizationId, invoice.subscriptionId, tx);
      const status = sub ? toStatus(sub.status) : null;
      if (status !== 'past_due' && status !== 'suspended') return undefined;
    }
    const stale = (reason: string) =>
      requestAudit(tx, {
        organizationId,
        actor,
        action: 'billing.checkout_intent_stale',
        resourceType: 'invoice',
        resourceId: invoice.id,
        outcome: 'failure',
        metadata: { reason },
      });

    const { version } = await this.change.inTransaction(tx, organizationId, actor, async () => {
      const live = await this.subscriptions.live(organizationId, tx);
      if (!intent) {
        // renewal paid: past_due / suspended → active
        if (!live || live.id !== invoice.subscriptionId || !['PAST_DUE', 'SUSPENDED'].includes(live.status)) return;
        await this.transitions.apply(tx, live, { to: 'active', reason: 'payment_succeeded', actor, now });
        return;
      }
      const price = await this.subscriptions.priceWithPlan(intent.planPriceId, tx);
      if (!price) return stale('price_missing');
      if (intent.kind === 'new_subscription') {
        const period = {
          currentPeriodStart: now,
          currentPeriodEnd: addInterval(now, price.interval, price.intervalCount),
        };
        if (!live) {
          await this.transitions.create(tx, organizationId, {
            price,
            status: 'active',
            reason: 'payment_succeeded',
            actor,
            ...period,
            metadata: { invoiceId: invoice.id },
          });
          return;
        }
        const status = toStatus(live.status);
        const free = live.planPrice.amountMinor === 0n;
        if (live.planPriceId === price.id || !(status === 'trialing' || (status === 'active' && free))) {
          return stale('subscription_changed');
        }
        await this.transitions.apply(tx, live, {
          to: 'active',
          reason: status === 'trialing' ? 'payment_succeeded' : 'plan_changed',
          actor,
          now,
          patch: {
            planId: price.plan.id,
            planPriceId: price.id,
            currency: price.currency,
            ...period,
            ...(status === 'trialing' ? { trialEndsAt: now } : {}),
            scheduledPlanPriceId: null,
            scheduledChangeAt: null,
          },
          planChange: { fromPlanKey: live.plan.key, toPlanKey: price.plan.key, effective: 'immediate' },
          metadata: { invoiceId: invoice.id },
        });
        return;
      }
      if (intent.kind === 'renewal') {
        const periodStart = new Date(intent.periodStart);
        const status = live ? toStatus(live.status) : null;
        if (
          !live ||
          live.id !== intent.subscriptionId ||
          !(status === 'active' || status === 'past_due' || status === 'suspended') ||
          live.currentPeriodEnd.getTime() !== periodStart.getTime()
        ) {
          return stale('subscription_changed');
        }
        const switching = live.planPriceId !== price.id;
        await this.transitions.apply(tx, live, {
          to: 'active',
          reason: status === 'active' ? (switching ? 'plan_changed' : 'renewed') : 'payment_succeeded',
          actor,
          now,
          patch: {
            currentPeriodStart: periodStart,
            currentPeriodEnd: new Date(intent.periodEnd),
            ...(switching ? { planId: price.plan.id, planPriceId: price.id, currency: price.currency } : {}),
            ...(live.scheduledPlanPriceId && (switching || live.scheduledPlanPriceId === price.id)
              ? { scheduledPlanPriceId: null, scheduledChangeAt: null }
              : {}),
          },
          ...(switching
            ? {
                planChange: { fromPlanKey: live.plan.key, toPlanKey: price.plan.key, effective: 'period_end' as const },
              }
            : {}),
          metadata: { invoiceId: invoice.id },
        });
        return;
      }
      // upgrade
      if (
        !live ||
        live.id !== intent.subscriptionId ||
        live.planPriceId !== intent.fromPlanPriceId ||
        toStatus(live.status) !== 'active'
      ) {
        return stale('subscription_changed');
      }
      await this.transitions.apply(tx, live, {
        to: 'active',
        reason: 'plan_changed',
        actor,
        now,
        patch: {
          planId: price.plan.id,
          planPriceId: price.id,
          currency: price.currency,
          ...(intent.restartPeriod
            ? { currentPeriodStart: now, currentPeriodEnd: addInterval(now, price.interval, price.intervalCount) }
            : {}),
          scheduledPlanPriceId: null,
          scheduledChangeAt: null,
        },
        planChange: { fromPlanKey: live.plan.key, toPlanKey: price.plan.key, effective: 'immediate' },
        metadata: { invoiceId: invoice.id },
      });
    });
    return version;
  }
}
