/**
 * Saga step `billing.org-provisioning` (ADR-0015, ARCHITECTURE §7 "Org provisioning", BILLING §10),
 * consumer of `organization.created` on `events.billing`, executed by the worker inside `consumeOnce`
 * (inbox row + effect in ONE `billing` transaction):
 *   ensure `billing_accounts` (unique organization_id) → if no live subscription, start the default plan
 *   (`billing.default_plan_key`, default `free`: ACTIVE; a plan with trial days: TRIALING) + subscription
 *   event → `entitlements_version` + 1 → outbox `subscription.status_changed` and `entitlements.changed`.
 * Idempotent three ways: inbox per (event, consumer), the account's unique organization id, and the
 * live-subscription partial unique index (a re-run finds the live subscription and stops).
 */
import {
  EVENT_TYPES,
  type EntitlementsChangedEvent,
  type IntegrationEvent,
  type SubscriptionStatusChangedEvent,
} from '@nexuscore/contracts';
import { writeOutboxEvent } from '@nexuscore/service-kit';
import { z } from 'zod';

import type { BillingEventHandler } from '../../../domain/billing-event-handler.js';
import { ProvisioningRepository } from '../infrastructure/provisioning.repository.js';

export const ORG_PROVISIONING_CONSUMER = 'billing.org-provisioning';
const DEFAULT_CURRENCY = 'USD';

const payloadSchema = z.object({
  organizationId: z.uuid(),
  name: z.string().min(1),
});

export class OrganizationProvisioningError extends Error {}

const addMonths = (date: Date, months: number): Date => {
  const result = new Date(date);
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
};

export const orgProvisioningHandler: BillingEventHandler = {
  consumer: ORG_PROVISIONING_CONSUMER,
  eventTypes: [EVENT_TYPES.ORGANIZATION_CREATED],
  async handle(event: IntegrationEvent, tx) {
    const payload = payloadSchema.parse(event.payload);
    // The tenant comes from the envelope written by core-api, and must agree with the payload (P14).
    if (event.organizationId !== payload.organizationId)
      throw new OrganizationProvisioningError(`event ${event.id}: organizationId mismatch`);
    const repo = new ProvisioningRepository(tx, payload.organizationId);

    const account = (await repo.findAccount()) ?? (await repo.createAccount(payload.name));
    if (await repo.hasLiveSubscription()) return;

    const plan = await repo.findDefaultPlan(DEFAULT_CURRENCY);
    if (!plan) throw new OrganizationProvisioningError('default plan or its monthly price is not configured');

    const now = new Date();
    const trial = plan.trialDays > 0 && !account.trialUsedAt;
    const trialEndsAt = trial ? new Date(now.getTime() + plan.trialDays * 86_400_000) : null;
    const status = trial ? 'TRIALING' : 'ACTIVE';
    const reason = trial ? 'trial_started' : 'free_plan_selected';
    const periodEnd =
      trialEndsAt ?? addMonths(now, plan.price.intervalCount * (plan.price.interval === 'YEAR' ? 12 : 1));

    const subscription = await repo.startSubscription({ plan, status, reason, now, periodEnd, trialEndsAt });
    const version = await repo.bumpEntitlementsVersion(account.id, trial ? now : null);

    await writeOutboxEvent<SubscriptionStatusChangedEvent['type'], SubscriptionStatusChangedEvent['payload']>(tx, {
      source: 'billing-service',
      type: EVENT_TYPES.SUBSCRIPTION_STATUS_CHANGED,
      aggregateType: 'subscription',
      aggregateId: subscription.id,
      organizationId: payload.organizationId,
      actor: { type: 'system' },
      payload: {
        subscriptionId: subscription.id,
        planKey: plan.key,
        from: null,
        to: trial ? 'trialing' : 'active',
        reason,
      },
    });
    await writeOutboxEvent<EntitlementsChangedEvent['type'], EntitlementsChangedEvent['payload']>(tx, {
      source: 'billing-service',
      type: EVENT_TYPES.ENTITLEMENTS_CHANGED,
      aggregateType: 'billing_account',
      aggregateId: account.id,
      organizationId: payload.organizationId,
      actor: { type: 'system' },
      payload: {
        organizationId: payload.organizationId,
        version,
        lostFeatures: [],
        gainedFeatures: plan.enabledFeatureKeys,
      },
    });
  },
};
