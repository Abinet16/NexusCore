/**
 * Feature (entitlement) catalog keys. Prefixes: flag. (boolean), limit. (gauge),
 * meter. (metered per period), module. (module install gate). See docs/BILLING.md §6.
 */

export const CORE_FEATURES = {
  LIMIT_MEMBERS: 'limit.members',
  LIMIT_PROJECTS: 'limit.projects',
  LIMIT_STORAGE_MB: 'limit.storage_mb',
  LIMIT_INSTALLED_MODULES: 'limit.installed_modules',
  METER_API_REQUESTS: 'meter.api_requests',
  FLAG_CUSTOM_ROLES: 'flag.custom_roles',
  FLAG_ADVANCED_REPORTING: 'flag.advanced_reporting',
  FLAG_AUDIT_EXPORT: 'flag.audit_export',
  MODULE_PROJECT_MANAGEMENT: 'module.project-management',
  MODULE_REPORTING_ANALYTICS: 'module.reporting-analytics',
} as const;

export type CoreFeatureKey = (typeof CORE_FEATURES)[keyof typeof CORE_FEATURES];
export type FeatureKey = CoreFeatureKey | `${'flag' | 'limit' | 'meter' | 'module'}.${string}`;

export type FeatureType = 'boolean' | 'limit' | 'metered';
export type MeterResetPeriod = 'billing_period' | 'calendar_month' | 'never';

export interface FeatureEntitlement {
  type: FeatureType;
  enabled: boolean;
  /** Cap for limit/metered features; null = unlimited (when enabled). */
  limit: number | null;
  /** Current usage for limit/metered features, when computed. */
  used?: number;
  /** Metered features only: the limit is a hard cap (plan metadata `hardMeters`); otherwise soft. */
  hard?: boolean;
}

export interface EntitlementSnapshot {
  organizationId: string;
  /** billing.billing_accounts.entitlements_version this snapshot was computed at. */
  version: number;
  computedAt: string;
  planKey: string;
  /** Where the base entitlements came from. */
  source: 'subscription' | 'fallback_plan';
  /** True while subscription is suspended: mutating feature routes are blocked. */
  readOnly: boolean;
  features: Record<string, FeatureEntitlement>;
  /** Current period start per metered feature (ISO), used as Redis usage counter period key. */
  meterPeriods: Record<string, string>;
}
