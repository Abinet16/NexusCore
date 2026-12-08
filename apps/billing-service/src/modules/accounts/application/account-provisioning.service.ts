/**
 * Billing-account provisioning (ADR-0015, ARCHITECTURE §7 "Org provisioning", BILLING §11) — one code path
 * for the `billing.org-provisioning` consumer (organization.created), the internal / admin `ensure` APIs and
 * the worker's `billing.provisioning-scan` repair job:
 *
 *   ensure `billing_accounts` (unique organization_id) → if no live subscription, start the default plan
 *   (`billing.default_plan_key`, default `free`: ACTIVE; a plan with trial days and an unused trial:
 *   TRIALING) inside an EntitlementChangeService unit of work (subscription + event + version + outbox
 *   `subscription.status_changed`, `entitlements.changed`, audit).
 *
 * Idempotent: account unique key, live-subscription partial unique index, and "live subscription exists →
 * nothing to do". Concurrent first calls (consumer + ensure) → the loser's unique violation is retried once.
 */
import { Injectable } from '@nestjs/common';
import type { EnsureBillingAccountResponse } from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';

import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BillingTransactionHost } from '../../../domain/tokens.js';
import { EntitlementChangeService } from '../../entitlements/application/entitlement-change.service.js';
import { EntitlementsVersionPublisher } from '../../entitlements/infrastructure/entitlements-version.adapter.js';
import { BillingSettingsRepository } from '../../settings/infrastructure/billing-settings.repository.js';
import type { BillingActor } from '../../shared/billing-actor.js';
import { addDays, addInterval } from '../../subscriptions/domain/periods.js';
import { SubscriptionTransitions } from '../../subscriptions/application/subscription-transitions.service.js';
import { SubscriptionsRepository } from '../../subscriptions/infrastructure/subscriptions.repository.js';
import { ProvisioningRepository } from '../infrastructure/provisioning.repository.js';

/** Default currency of new subscriptions (BILLING §1.6: Stripe in USD). */
export const DEFAULT_CURRENCY = 'USD';

export interface ProvisioningOutcome {
  created: boolean;
  /** A subscription was started (entitlements changed → publish `ent:ver`). */
  started: boolean;
  version: number;
}

const isUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';

@Injectable()
export class AccountProvisioningService {
  constructor(
    private readonly transactions: BillingTransactionHost,
    private readonly accounts: ProvisioningRepository,
    private readonly subscriptions: SubscriptionsRepository,
    private readonly transitions: SubscriptionTransitions,
    private readonly change: EntitlementChangeService,
    private readonly settings: BillingSettingsRepository,
    private readonly publisher: EntitlementsVersionPublisher,
  ) {}

  /** The saga step inside a caller-owned transaction (consumeOnce). The caller publishes `ent:ver`. */
  async provisionInTransaction(
    tx: BillingDbTransaction,
    organizationId: string,
    organizationName: string,
    actor: BillingActor,
  ): Promise<ProvisioningOutcome> {
    const existing = await this.accounts.findAccount(tx, organizationId);
    const account = existing ?? (await this.accounts.createAccount(tx, organizationId, organizationName));
    if (account.closedAt) return { created: false, started: false, version: account.entitlementsVersion };
    if (await this.subscriptions.live(organizationId, tx))
      return { created: !existing, started: false, version: account.entitlementsVersion };

    const { defaultPlanKey } = await this.settings.read(tx);
    const price = await this.accounts.monthlyPrice(tx, defaultPlanKey, DEFAULT_CURRENCY);
    if (!price)
      throw new AppException(
        'INTERNAL_ERROR',
        `Default plan "${defaultPlanKey}" or its monthly price is not configured.`,
      );

    const now = new Date();
    const trial = price.plan.trialDays > 0 && !(await this.subscriptions.trialUsed(tx, organizationId));
    const trialEndsAt = trial ? addDays(now, price.plan.trialDays) : null;
    const { version } = await this.change.inTransaction(tx, organizationId, actor, async (inner) => {
      await this.transitions.create(inner, organizationId, {
        price,
        status: trial ? 'trialing' : 'active',
        reason: trial ? 'trial_started' : 'free_plan_selected',
        actor,
        currentPeriodStart: now,
        currentPeriodEnd: trialEndsAt ?? addInterval(now, price.interval, price.intervalCount),
        trialEndsAt,
        metadata: { source: 'provisioning' },
      });
      if (trial) await this.subscriptions.markTrialUsed(inner, organizationId, now);
    });
    return { created: !existing, started: true, version };
  }

  /** Idempotent repair (`POST /internal/v1/accounts/:orgId/ensure`, admin ensure, provisioning-scan). */
  async ensure(
    organizationId: string,
    organizationName: string,
    actor: BillingActor,
  ): Promise<EnsureBillingAccountResponse> {
    const attempt = () =>
      this.transactions.run((tx) => this.provisionInTransaction(tx, organizationId, organizationName, actor), {
        timeout: 15_000,
      });
    let outcome: ProvisioningOutcome;
    try {
      outcome = await attempt();
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      outcome = await attempt(); // lost a race with the consumer → the second run sees its rows
    }
    if (outcome.started) await this.publisher.publish(organizationId, outcome.version);
    return { organizationId, created: outcome.created, entitlementsVersion: outcome.version };
  }
}
