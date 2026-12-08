import type { AdminSubscriptionView, SubscriptionEventView, SubscriptionView } from '@nexuscore/contracts';

import { iso, toPriceView, toStatus } from '../../shared/billing-mappers.js';
import type { SubscriptionRecord } from '../infrastructure/subscriptions.repository.js';

export function toSubscriptionView(s: SubscriptionRecord): SubscriptionView {
  return {
    id: s.id,
    organizationId: s.organizationId,
    status: toStatus(s.status),
    plan: { id: s.plan.id, key: s.plan.key, name: s.plan.name },
    price: toPriceView(s.planPrice),
    currency: s.currency,
    currentPeriodStart: s.currentPeriodStart.toISOString(),
    currentPeriodEnd: s.currentPeriodEnd.toISOString(),
    trialStartsAt: iso(s.trialStartsAt),
    trialEndsAt: iso(s.trialEndsAt),
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
    cancelledAt: iso(s.cancelledAt),
    endedAt: iso(s.endedAt),
    scheduledChange:
      s.scheduledPlanPrice && s.scheduledChangeAt
        ? {
            planPriceId: s.scheduledPlanPrice.id,
            planKey: s.scheduledPlanPrice.plan.key,
            effectiveAt: s.scheduledChangeAt.toISOString(),
          }
        : null,
    version: s.version,
    createdAt: s.createdAt.toISOString(),
  };
}

export const toAdminSubscriptionView = (
  s: SubscriptionRecord & { account: { organizationName: string } },
): AdminSubscriptionView => ({ ...toSubscriptionView(s), organizationName: s.account.organizationName });

export function toSubscriptionEventView(e: {
  id: string;
  subscriptionId: string;
  fromStatus: string | null;
  toStatus: string;
  reason: string;
  actorType: string;
  actorUserId: string | null;
  metadata: unknown;
  createdAt: Date;
}): SubscriptionEventView {
  return {
    id: e.id,
    subscriptionId: e.subscriptionId,
    fromStatus: e.fromStatus ? toStatus(e.fromStatus) : null,
    toStatus: toStatus(e.toStatus),
    reason: e.reason,
    actorType: e.actorType.toLowerCase() as SubscriptionEventView['actorType'],
    actorUserId: e.actorUserId,
    metadata: (e.metadata as Record<string, unknown> | null) ?? null,
    createdAt: e.createdAt.toISOString(),
  };
}
