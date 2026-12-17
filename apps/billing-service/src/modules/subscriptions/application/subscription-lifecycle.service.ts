/**
 * Subscription lifecycle scans (BILLING §7; worker queue `billing.lifecycle`, ARCHITECTURE §9). They only use
 * the billing database and Redis — never core-api — so they keep running while core is down (§11).
 *
 *   trial-expiry-scan      TRIALING past trial_ends_at → cancelled (cancel_at_period_end) | active (free
 *                          plan) | expired (no payment method — saved methods / charges are Phase 6)
 *   period-end-scan        ACTIVE past current_period_end → cancelled (cancel_at_period_end) | scheduled
 *                          downgrade to a free plan applied (plan_changed) | free plan renewed (period rolled);
 *                          paid renewals (invoice, charge, period roll) belong to RenewalsService
 *   grace-scan             ACTIVE with an OPEN invoice past due → past_due (invoice_overdue);
 *                          PAST_DUE longer than billing.grace_period_days (7) → suspended
 *   suspension-scan        SUSPENDED longer than billing.suspension_days (30) → expired; OPEN invoices of
 *                          the subscription → UNCOLLECTIBLE
 *   override-expiry-scan   expired organization_entitlement_overrides removed (+ version bump, audit)
 *
 * Each candidate is processed in its own EntitlementChangeService unit of work (account lock → re-read →
 * re-check → transition → version bump → events) so concurrent workers and user actions are safe: a
 * candidate that no longer qualifies is skipped.
 */
import { Inject, Injectable } from '@nestjs/common';
import { EVENT_TYPES, type NotificationRequestedEvent } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import { LOGGER, writeOutboxEvent } from '@nexuscore/service-kit';

import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { EntitlementChangeService } from '../../entitlements/application/entitlement-change.service.js';
import { OverridesRepository } from '../../entitlements/infrastructure/overrides.repository.js';
import { BillingSettingsRepository } from '../../settings/infrastructure/billing-settings.repository.js';
import { requestAudit, SYSTEM_ACTOR } from '../../shared/billing-actor.js';
import { addDays, addInterval } from '../domain/periods.js';
import { type SubscriptionRecord, SubscriptionsRepository } from '../infrastructure/subscriptions.repository.js';
import { SubscriptionTransitions } from './subscription-transitions.service.js';

export const BILLING_LIFECYCLE_JOBS = {
  TRIAL_EXPIRY_SCAN: 'subscription.trial-expiry-scan',
  PERIOD_END_SCAN: 'subscription.period-end-scan',
  GRACE_SCAN: 'subscription.grace-scan',
  SUSPENSION_SCAN: 'subscription.suspension-scan',
  OVERRIDE_EXPIRY_SCAN: 'entitlement-override.expire-scan',
  PROVISIONING_SCAN: 'billing.provisioning-scan',
} as const;

const BATCH = 100;

export interface ScanResult {
  processed: number;
  skipped: number;
  failed: number;
}

@Injectable()
export class SubscriptionLifecycleService {
  constructor(
    private readonly subscriptions: SubscriptionsRepository,
    private readonly transitions: SubscriptionTransitions,
    private readonly change: EntitlementChangeService,
    private readonly settings: BillingSettingsRepository,
    private readonly overrides: OverridesRepository,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Runs `step` per candidate in its own unit of work; `step` returns false when nothing applied. */
  private async each(
    job: string,
    candidates: { id: string; organizationId: string }[],
    step: (tx: BillingDbTransaction, sub: SubscriptionRecord) => Promise<boolean>,
  ): Promise<ScanResult> {
    const result: ScanResult = { processed: 0, skipped: 0, failed: 0 };
    for (const candidate of candidates) {
      try {
        let applied = false;
        await this.change.run(candidate.organizationId, SYSTEM_ACTOR, async (tx) => {
          const sub = await this.subscriptions.byId(candidate.organizationId, candidate.id, tx);
          applied = sub ? await step(tx, sub) : false;
          if (!applied) throw new SkipCandidate();
        });
        result.processed += applied ? 1 : 0;
      } catch (error) {
        if (error instanceof SkipCandidate) result.skipped++;
        else {
          result.failed++;
          this.logger.error({ err: error, job, subscriptionId: candidate.id }, 'lifecycle step failed');
        }
      }
    }
    return result;
  }

  async trialExpiryScan(now = new Date()): Promise<ScanResult> {
    const due = await this.subscriptions.dueTrials(now, BATCH);
    return this.each(BILLING_LIFECYCLE_JOBS.TRIAL_EXPIRY_SCAN, due, async (tx, sub) => {
      if (sub.status !== 'TRIALING' || !sub.trialEndsAt || sub.trialEndsAt > now) return false;
      if (sub.cancelAtPeriodEnd) {
        await this.transitions.apply(tx, sub, {
          to: 'cancelled',
          reason: 'period_end_with_cancel_at_period_end',
          actor: SYSTEM_ACTOR,
          now,
        });
      } else if (sub.planPrice.amountMinor === 0n) {
        await this.transitions.apply(tx, sub, {
          to: 'active',
          reason: 'trial_converted',
          actor: SYSTEM_ACTOR,
          now,
          patch: {
            currentPeriodStart: now,
            currentPeriodEnd: addInterval(now, sub.planPrice.interval, sub.planPrice.intervalCount),
          },
        });
      } else {
        // no saved payment method in Phase 5 → the trial ends without payment; the org falls back to the fallback plan
        await this.transitions.apply(tx, sub, {
          to: 'expired',
          reason: 'trial_ended_without_payment',
          actor: SYSTEM_ACTOR,
          now,
        });
        await this.notify(
          tx,
          sub,
          'billing.trial_ended',
          'Your trial has ended',
          `The ${sub.plan.name} trial has ended. Your organization is now on the free plan.`,
        );
      }
      return true;
    });
  }

  async periodEndScan(now = new Date()): Promise<ScanResult> {
    const due = await this.subscriptions.duePeriodEnds(now, BATCH);
    return this.each(BILLING_LIFECYCLE_JOBS.PERIOD_END_SCAN, due, async (tx, sub) => {
      if (sub.status !== 'ACTIVE' || sub.currentPeriodEnd > now) return false;
      if (sub.cancelAtPeriodEnd) {
        await this.transitions.apply(tx, sub, {
          to: 'cancelled',
          reason: 'period_end_with_cancel_at_period_end',
          actor: SYSTEM_ACTOR,
          now,
        });
        return true;
      }
      // A scheduled change to a PAID price is applied by the renewal invoice (RenewalsService); only a free
      // target needs no payment and switches here.
      if (
        sub.scheduledPlanPrice &&
        sub.scheduledPlanPrice.amountMinor === 0n &&
        sub.scheduledChangeAt &&
        sub.scheduledChangeAt <= now
      ) {
        const next = sub.scheduledPlanPrice;
        const start = sub.currentPeriodEnd;
        await this.transitions.apply(tx, sub, {
          to: 'active',
          reason: 'plan_changed',
          actor: SYSTEM_ACTOR,
          now,
          patch: {
            planId: next.plan.id,
            planPriceId: next.id,
            currency: next.currency,
            ...this.rolledPeriod(start, next.interval, next.intervalCount, now),
            scheduledPlanPriceId: null,
            scheduledChangeAt: null,
          },
          planChange: { fromPlanKey: sub.plan.key, toPlanKey: next.plan.key, effective: 'period_end' },
        });
        return true;
      }
      if (sub.planPrice.amountMinor === 0n) {
        await this.transitions.apply(tx, sub, {
          to: 'active',
          reason: 'renewed',
          actor: SYSTEM_ACTOR,
          now,
          patch: this.rolledPeriod(sub.currentPeriodEnd, sub.planPrice.interval, sub.planPrice.intervalCount, now),
        });
        return true;
      }
      return false; // paid renewal: invoice + collection + period roll (RenewalsService); unpaid → grace-scan
    });
  }

  /** Next period starting at the last boundary ≤ now (covers downtime longer than one period). */
  private rolledPeriod(start: Date, interval: 'MONTH' | 'YEAR', count: number, now: Date) {
    let periodStart = start;
    let periodEnd = addInterval(periodStart, interval, count);
    while (periodEnd <= now) {
      periodStart = periodEnd;
      periodEnd = addInterval(periodStart, interval, count);
    }
    return { currentPeriodStart: periodStart, currentPeriodEnd: periodEnd };
  }

  async graceScan(now = new Date()): Promise<ScanResult & { overdue: ScanResult }> {
    const overdueCandidates = (await this.subscriptions.overdue(now, BATCH)).map((r) => ({
      id: r.subscriptionId,
      organizationId: r.organizationId,
    }));
    const overdue = await this.each(BILLING_LIFECYCLE_JOBS.GRACE_SCAN, overdueCandidates, async (tx, sub) => {
      if (sub.status !== 'ACTIVE' || !(await this.subscriptions.hasOverdueInvoice(tx, sub.organizationId, sub.id, now)))
        return false;
      await this.transitions.apply(tx, sub, { to: 'past_due', reason: 'invoice_overdue', actor: SYSTEM_ACTOR, now });
      await this.notify(
        tx,
        sub,
        'billing.payment_overdue',
        'Payment overdue',
        'An invoice of your subscription is overdue. Please pay it to keep full access.',
      );
      return true;
    });
    const { gracePeriodDays } = await this.settings.read();
    const cutoff = addDays(now, -gracePeriodDays);
    const pastDue = await this.subscriptions.pastDueSince(cutoff, BATCH);
    const suspended = await this.each(BILLING_LIFECYCLE_JOBS.GRACE_SCAN, pastDue, async (tx, sub) => {
      if (sub.status !== 'PAST_DUE' || !sub.pastDueAt || sub.pastDueAt > cutoff) return false;
      await this.transitions.apply(tx, sub, {
        to: 'suspended',
        reason: 'grace_period_elapsed',
        actor: SYSTEM_ACTOR,
        now,
        metadata: { gracePeriodDays },
      });
      await this.notify(
        tx,
        sub,
        'billing.subscription_suspended',
        'Subscription suspended',
        'Your subscription is suspended: features are read-only until the overdue invoice is paid.',
      );
      return true;
    });
    return { ...suspended, overdue };
  }

  async suspensionScan(now = new Date()): Promise<ScanResult> {
    const { suspensionDays } = await this.settings.read();
    const cutoff = addDays(now, -suspensionDays);
    const due = await this.subscriptions.suspendedSince(cutoff, BATCH);
    return this.each(BILLING_LIFECYCLE_JOBS.SUSPENSION_SCAN, due, async (tx, sub) => {
      if (sub.status !== 'SUSPENDED' || !sub.suspendedAt || sub.suspendedAt > cutoff) return false;
      const uncollectible = await this.subscriptions.markOpenInvoicesUncollectible(tx, sub.organizationId, sub.id);
      await this.transitions.apply(tx, sub, {
        to: 'expired',
        reason: 'suspension_period_elapsed',
        actor: SYSTEM_ACTOR,
        now,
        metadata: { suspensionDays, invoicesMarkedUncollectible: uncollectible },
      });
      return true;
    });
  }

  async overrideExpiryScan(now = new Date()): Promise<ScanResult> {
    const due = await this.overrides.expired(now, BATCH);
    const result: ScanResult = { processed: 0, skipped: 0, failed: 0 };
    const byOrg = new Map<string, typeof due>();
    for (const row of due) byOrg.set(row.organizationId, [...(byOrg.get(row.organizationId) ?? []), row]);
    for (const [organizationId, rows] of byOrg) {
      try {
        await this.change.run(organizationId, SYSTEM_ACTOR, async (tx) => {
          for (const row of rows) {
            if (!(await this.overrides.deleteIfExpired(tx, organizationId, row.id, now))) continue;
            await requestAudit(tx, {
              organizationId,
              actor: SYSTEM_ACTOR,
              action: 'entitlement_override.expired',
              resourceType: 'entitlement_override',
              resourceId: row.featureKey,
              metadata: { featureKey: row.featureKey, expiresAt: row.expiresAt?.toISOString() ?? null },
            });
          }
        });
        result.processed += rows.length;
      } catch (error) {
        result.failed += rows.length;
        this.logger.error({ err: error, organizationId }, 'override expiry failed');
      }
    }
    return result;
  }

  private async notify(tx: BillingDbTransaction, sub: SubscriptionRecord, type: string, title: string, body: string) {
    await writeOutboxEvent<NotificationRequestedEvent['type'], NotificationRequestedEvent['payload']>(tx, {
      source: 'billing-service',
      type: EVENT_TYPES.NOTIFICATION_REQUESTED,
      aggregateType: 'subscription',
      aggregateId: sub.id,
      organizationId: sub.organizationId,
      actor: { type: 'system' },
      payload: {
        recipients: { kind: 'billing_contacts' },
        type,
        title,
        body,
        actionUrl: '/billing',
        data: { subscriptionId: sub.id, planKey: sub.plan.key },
        channels: ['in_app', 'email'],
      },
    });
  }
}

/** Internal signal: the candidate no longer qualifies → roll back the (empty) unit of work. */
class SkipCandidate extends Error {}
