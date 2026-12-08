/**
 * Entitlement decorators (BILLING §6.3, API-CONTRACTS §6 "Ent" column) shared by core-api (EntitlementGuard)
 * and module routes (plugin SDK, P8):
 *
 *   @RequireFeature('flag.custom_roles')        the org's snapshot must have the feature enabled
 *
 * Applied to MUTATING routes only — reads are never entitlement-gated (BILLING §6.3). The guard evaluates it
 * against a CURRENT-version snapshot (fail closed → 503 DEPENDENCY_UNAVAILABLE when billing-service is down
 * and no current snapshot is cached), answers 403 ENTITLEMENT_REQUIRED (`meta.feature`) when the feature is
 * missing and 403 SUBSCRIPTION_INACTIVE while the subscription is suspended (snapshot `readOnly`).
 */
import { SetMetadata } from '@nestjs/common';

export const REQUIRED_FEATURES_KEY = 'nexuscore:required-features';

export const RequireFeature = (...featureKeys: [string, ...string[]]): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_FEATURES_KEY, featureKeys);
