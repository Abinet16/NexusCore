/**
 * SubscriptionTransitions — the ONLY code path that creates subscriptions or changes their status / plan
 * (BILLING §3.2). Runs inside a caller transaction (normally an EntitlementChangeService unit of work, which
 * holds the account row lock and bumps `entitlements_version`):
 *
 *   SubscriptionStateMachine.assertTransition(from, to, reason)   → 409 INVALID_STATE_TRANSITION
 *   UPDATE subscriptions SET … , version = version + 1 WHERE id = ? AND version = ?   (0 rows → 409 CONFLICT)
 *   INSERT subscription_events
 *   outbox subscription.status_changed (+ subscription.plan_changed) + audit.record_requested
 */
import { Injectable } from '@nestjs/common';
import {
  EVENT_TYPES,
  type SubscriptionPlanChangedEvent,
  type SubscriptionStatus,
  type SubscriptionStatusChangedEvent,
  type SubscriptionTransitionReason,
} from '@nexuscore/contracts';
import { AppException, writeOutboxEvent } from '@nexuscore/service-kit';

import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import {
  actorTypeOf,
  actorUserIdOf,
  type BillingActor,
  eventActorOf,
  requestAudit,
} from '../../shared/billing-actor.js';
import { toDbStatus, toStatus } from '../../shared/billing-mappers.js';
import {
  assertTransition,
  type FromStatus,
  InvalidStateTransitionError,
  transitionTimestamps,
} from '../domain/subscription-state-machine.js';
import {
  type PriceWithPlan,
  type SubscriptionRecord,
  SubscriptionsRepository,
  type SubscriptionUpdate,
} from '../infrastructure/subscriptions.repository.js';

export const invalidTransition = (error: InvalidStateTransitionError) =>
  new AppException('INVALID_STATE_TRANSITION', error.message, {
    meta: { from: error.from ?? 'new', to: error.to, reason: error.reason },
  });

const concurrentChange = () =>
  new AppException('CONFLICT', 'The subscription was changed concurrently. Reload and retry.', {
    meta: { rule: 'concurrent_modification' },
  });

function check(from: FromStatus, to: SubscriptionStatus, reason: SubscriptionTransitionReason): void {
  try {
    assertTransition(from, to, reason);
  } catch (error) {
    if (error instanceof InvalidStateTransitionError) throw invalidTransition(error);
    throw error;
  }
}

export interface TransitionInput {
  to: SubscriptionStatus;
  reason: SubscriptionTransitionReason;
  actor: BillingActor;
  /** Extra column changes (period roll, plan switch, cancellation reason, …). */
  patch?: SubscriptionUpdate;
  /** Set when the plan changes (emits subscription.plan_changed). */
  planChange?: { fromPlanKey: string; toPlanKey: string; effective: 'immediate' | 'period_end' };
  metadata?: Record<string, unknown>;
  now?: Date;
}

export interface CreateInput {
  price: PriceWithPlan;
  status: 'trialing' | 'active';
  reason: SubscriptionTransitionReason;
  actor: BillingActor;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  trialEndsAt?: Date | null;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class SubscriptionTransitions {
  constructor(private readonly repo: SubscriptionsRepository) {}

  async create(tx: BillingDbTransaction, organizationId: string, input: CreateInput): Promise<SubscriptionRecord> {
    check(null, input.status, input.reason);
    const created = await this.repo.create(tx, organizationId, {
      planId: input.price.plan.id,
      planPriceId: input.price.id,
      status: toDbStatus(input.status),
      currency: input.price.currency,
      currentPeriodStart: input.currentPeriodStart,
      currentPeriodEnd: input.currentPeriodEnd,
      trialStartsAt: input.trialEndsAt ? input.currentPeriodStart : null,
      trialEndsAt: input.trialEndsAt ?? null,
    });
    await this.recordChange(tx, created, null, input.status, input.reason, input.actor, input.metadata);
    return created;
  }

  async apply(
    tx: BillingDbTransaction,
    current: SubscriptionRecord,
    input: TransitionInput,
  ): Promise<SubscriptionRecord> {
    const from = toStatus(current.status);
    check(from, input.to, input.reason);
    const now = input.now ?? new Date();
    const data: SubscriptionUpdate = {
      ...transitionTimestamps(from, input.to, now),
      ...(input.patch ?? {}),
      status: toDbStatus(input.to),
    };
    const updated = await this.repo.updateVersioned(tx, current.organizationId, current.id, current.version, data);
    if (!updated) throw concurrentChange();
    const after = (await this.repo.byId(current.organizationId, current.id, tx))!;
    await this.recordChange(tx, after, from, input.to, input.reason, input.actor, input.metadata);
    if (input.planChange) {
      await writeOutboxEvent<SubscriptionPlanChangedEvent['type'], SubscriptionPlanChangedEvent['payload']>(tx, {
        source: 'billing-service',
        type: EVENT_TYPES.SUBSCRIPTION_PLAN_CHANGED,
        aggregateType: 'subscription',
        aggregateId: after.id,
        organizationId: after.organizationId,
        actor: eventActorOf(input.actor),
        payload: { subscriptionId: after.id, ...input.planChange },
      });
      await requestAudit(tx, {
        organizationId: after.organizationId,
        actor: input.actor,
        action: 'billing.plan_changed',
        resourceType: 'subscription',
        resourceId: after.id,
        metadata: {
          before: { planKey: input.planChange.fromPlanKey },
          after: { planKey: input.planChange.toPlanKey },
          effective: input.planChange.effective,
        },
      });
    }
    return after;
  }

  /** Non-status updates of a live subscription (cancel-at-period-end flag, scheduled change) — versioned + audited. */
  async update(
    tx: BillingDbTransaction,
    current: SubscriptionRecord,
    patch: SubscriptionUpdate,
    audit: { actor: BillingActor; action: string; metadata: Record<string, unknown> },
  ): Promise<SubscriptionRecord> {
    const updated = await this.repo.updateVersioned(tx, current.organizationId, current.id, current.version, patch);
    if (!updated) throw concurrentChange();
    await requestAudit(tx, {
      organizationId: current.organizationId,
      actor: audit.actor,
      action: audit.action,
      resourceType: 'subscription',
      resourceId: current.id,
      metadata: audit.metadata,
    });
    return (await this.repo.byId(current.organizationId, current.id, tx))!;
  }

  private async recordChange(
    tx: BillingDbTransaction,
    sub: SubscriptionRecord,
    from: SubscriptionStatus | null,
    to: SubscriptionStatus,
    reason: SubscriptionTransitionReason,
    actor: BillingActor,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await this.repo.insertEvent(tx, sub.organizationId, {
      subscriptionId: sub.id,
      fromStatus: from ? toDbStatus(from) : null,
      toStatus: toDbStatus(to),
      reason,
      actorType: actorTypeOf(actor),
      actorUserId: actorUserIdOf(actor),
      ...(metadata ? { metadata: metadata as never } : {}),
    });
    await writeOutboxEvent<SubscriptionStatusChangedEvent['type'], SubscriptionStatusChangedEvent['payload']>(tx, {
      source: 'billing-service',
      type: EVENT_TYPES.SUBSCRIPTION_STATUS_CHANGED,
      aggregateType: 'subscription',
      aggregateId: sub.id,
      organizationId: sub.organizationId,
      actor: eventActorOf(actor),
      payload: { subscriptionId: sub.id, planKey: sub.plan.key, from, to, reason },
    });
    await requestAudit(tx, {
      organizationId: sub.organizationId,
      actor,
      action: 'subscription.status_changed',
      resourceType: 'subscription',
      resourceId: sub.id,
      metadata: { from, to, reason, planKey: sub.plan.key, ...(metadata ?? {}) },
    });
  }
}
