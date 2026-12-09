/**
 * Pure validation of a plan-entitlement replacement (API-CONTRACTS §6.16 (B)): every feature must exist and the
 * value must fit the feature kind. BOOLEAN features carry no limit; LIMIT / METERED carry a cap, `null` with
 * `enabled = true` meaning unlimited. A disabled entitlement never stores a limit.
 */
import { BILLING_RULES } from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';

export interface EntitlementInput {
  featureKey: string;
  enabled: boolean;
  limitValue?: number | null | undefined;
}

export interface FeatureKind {
  id: string;
  key: string;
  type: 'BOOLEAN' | 'LIMIT' | 'METERED';
}

export interface ResolvedEntitlement {
  featureId: string;
  featureKey: string;
  enabled: boolean;
  limitValue: bigint | null;
}

export function validatePlanEntitlements(
  input: readonly EntitlementInput[],
  features: readonly FeatureKind[],
): ResolvedEntitlement[] {
  const byKey = new Map(features.map((f) => [f.key, f]));
  const unknown = input.filter((e) => !byKey.has(e.featureKey)).map((e) => e.featureKey);
  if (unknown.length > 0)
    throw new AppException('BUSINESS_RULE_VIOLATION', 'Unknown feature.', {
      meta: { rule: BILLING_RULES.UNKNOWN_FEATURE, feature: unknown.join(', ') },
    });
  return input.map((e) => {
    const feature = byKey.get(e.featureKey)!;
    const hasLimit = e.limitValue !== null && e.limitValue !== undefined;
    if (feature.type === 'BOOLEAN' && hasLimit)
      throw new AppException('BUSINESS_RULE_VIOLATION', 'A boolean feature cannot have a limit.', {
        meta: { rule: BILLING_RULES.FEATURE_TYPE_MISMATCH, feature: e.featureKey, type: 'boolean' },
      });
    return {
      featureId: feature.id,
      featureKey: feature.key,
      enabled: e.enabled,
      limitValue: feature.type === 'BOOLEAN' || !e.enabled || !hasLimit ? null : BigInt(e.limitValue as number),
    };
  });
}
