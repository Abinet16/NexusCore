/**
 * Entitlement resolution (pure; BILLING §6.2):
 *
 *   base   = plan of the live subscription (trialing / active / past_due / suspended) else the fallback plan
 *   value  = live override (not expired) ?? base plan entitlement ?? { enabled: false }
 *   readOnly = live subscription is suspended
 *   meterPeriods: BILLING_PERIOD → subscription current_period_start (calendar month without a live
 *                 subscription), CALENDAR_MONTH → calendar month start, NEVER → epoch
 */
import type {
  EntitlementSnapshot,
  FeatureEntitlement,
  FeatureType,
  MeterResetPeriod,
  SubscriptionStatus,
} from '@nexuscore/contracts';

import { calendarMonthStart, NEVER_PERIOD_START } from '../../subscriptions/domain/periods.js';

export interface CatalogFeature {
  key: string;
  type: FeatureType;
  resetPeriod: MeterResetPeriod | null;
}

export interface PlanValue {
  enabled: boolean;
  limit: number | null;
}

export interface ResolverInput {
  organizationId: string;
  version: number;
  now: Date;
  catalog: readonly CatalogFeature[];
  plan: { key: string; entitlements: ReadonlyMap<string, PlanValue>; hardMeters: readonly string[] };
  source: 'subscription' | 'fallback_plan';
  subscription: { status: SubscriptionStatus; currentPeriodStart: Date } | null;
  overrides: readonly { featureKey: string; enabled: boolean; limit: number | null; expiresAt: Date | null }[];
}

export function resolveEntitlements(input: ResolverInput): EntitlementSnapshot {
  const overrides = new Map(
    input.overrides
      .filter((o) => o.expiresAt === null || o.expiresAt.getTime() > input.now.getTime())
      .map((o) => [o.featureKey, o]),
  );
  const features: Record<string, FeatureEntitlement> = {};
  const meterPeriods: Record<string, string> = {};
  for (const feature of input.catalog) {
    const value = overrides.get(feature.key) ?? input.plan.entitlements.get(feature.key) ?? null;
    const enabled = value?.enabled ?? false;
    const entry: FeatureEntitlement = {
      type: feature.type,
      enabled,
      limit: feature.type === 'boolean' ? null : enabled ? (value?.limit ?? null) : 0,
    };
    if (feature.type === 'metered') {
      entry.hard = input.plan.hardMeters.includes(feature.key);
      meterPeriods[feature.key] = meterPeriodStart(feature.resetPeriod, input.subscription, input.now).toISOString();
    }
    features[feature.key] = entry;
  }
  return {
    organizationId: input.organizationId,
    version: input.version,
    computedAt: input.now.toISOString(),
    planKey: input.plan.key,
    source: input.source,
    readOnly: input.subscription?.status === 'suspended',
    features,
    meterPeriods,
  };
}

export function meterPeriodStart(
  resetPeriod: MeterResetPeriod | null,
  subscription: ResolverInput['subscription'],
  now: Date,
): Date {
  if (resetPeriod === 'never') return NEVER_PERIOD_START;
  if (resetPeriod === 'billing_period' && subscription) return subscription.currentPeriodStart;
  return calendarMonthStart(now);
}

/** Keys of enabled features (for `entitlements.changed` lost / gained lists). */
export const enabledKeys = (snapshot: Pick<EntitlementSnapshot, 'features'>): Set<string> =>
  new Set(
    Object.entries(snapshot.features)
      .filter(([, f]) => f.enabled)
      .map(([k]) => k),
  );

export function diffFeatures(before: Set<string>, after: Set<string>): { lost: string[]; gained: string[] } {
  return {
    lost: [...before].filter((k) => !after.has(k)).sort(),
    gained: [...after].filter((k) => !before.has(k)).sort(),
  };
}
