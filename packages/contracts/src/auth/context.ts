/**
 * Tenant and authorization context types. See docs/MULTI-TENANCY.md §3, AUTHORIZATION.md §4–§5.
 */
import type { EntitlementSnapshot } from '../billing/features.js';
import type { SubscriptionStatus } from '../billing/subscription.js';
import type { NavigationItem } from '../modules/manifest.js';
import type { PermissionKey, PlatformRole, SystemRoleKey } from './permissions.js';

/** Scope tuple. Org-wide = { type: 'organization', id: organizationId }. */
export interface AuthorizationScope {
  type: 'organization' | (string & {});
  id: string;
}

export const ORGANIZATION_SCOPE_TYPE = 'organization' as const;

/** Resource descriptor for scoped checks; ancestors express hierarchy (e.g. task → project). */
export interface ResourceRef {
  type: string;
  id: string;
  ancestors?: { type: string; id: string }[];
}

export type PermissionEffect = 'allow' | 'deny';

export type AuthorizationDecisionReason =
  'GRANTED' | 'EXPLICIT_DENY' | 'NO_GRANT' | 'MODULE_INACTIVE' | 'NOT_A_MEMBER' | 'UNKNOWN_PERMISSION';

export interface AuthorizationDecision {
  allowed: boolean;
  reason: AuthorizationDecisionReason;
  source?: { kind: 'role' | 'override'; id: string; scope: AuthorizationScope };
}

/** Server-side request tenant context (never accepted from clients). */
export interface TenantContext {
  organizationId: string;
  membershipId: string;
  userId: string;
  authzVersion: number;
  entitlementsVersion: number;
}

export interface ScopedGrant {
  permission: PermissionKey;
  scope: AuthorizationScope;
}

/**
 * Result of `resolveAccessibleScopes(set, permission, resourceType)` (AUTHORIZATION §4): `all` when the
 * permission is held org-wide (minus `deniedIds`), otherwise the explicit resource ids it is held on.
 */
export type AccessibleScopes = { all: true; deniedIds: string[] } | { all: false; ids: string[]; deniedIds: string[] };

export interface EffectivePermissions {
  membershipId: string;
  /** Org-wide effective permission keys (after deny precedence). */
  permissions: PermissionKey[];
  scopedGrants: ScopedGrant[];
  scopedDenies: ScopedGrant[];
  /** Explain view (roles.read): where each grant/deny came from. */
  sources?: {
    permission: PermissionKey;
    effect: PermissionEffect;
    kind: 'role' | 'override';
    sourceId: string;
    sourceName: string;
    scope: AuthorizationScope;
    expiresAt?: string;
  }[];
}

export type MembershipStatus = 'active' | 'suspended' | 'removed';
export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';
export type OrganizationStatus = 'active' | 'suspended' | 'deleted';

export interface RoleSummary {
  id: string;
  key: SystemRoleKey | (string & {});
  name: string;
  isSystem: boolean;
}

export interface OrganizationSummary {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  status: OrganizationStatus;
}

export interface InstalledModuleSummary {
  key: string;
  name: string;
  version: string;
  status: 'installing' | 'active' | 'inactive' | 'failed' | 'uninstalling' | 'uninstalled';
}

/** Response of GET /api/v1/orgs/:orgId/context — bootstrap for the org workspace UI. */
export interface OrganizationContext {
  organization: OrganizationSummary;
  membership: { id: string; status: MembershipStatus; roles: RoleSummary[] };
  permissions: PermissionKey[];
  scopedPermissions: ScopedGrant[];
  /**
   * Entitlement snapshot from core's billing snapshot cache. `null` until the core EntitlementsClient
   * exists (P5-3) or when no snapshot (not even last-known-good) is available — UIs must treat `null` as
   * "unknown" and rely on API answers (403 ENTITLEMENT_REQUIRED).
   */
  entitlements: EntitlementSnapshot | null;
  subscription: {
    id: string;
    status: SubscriptionStatus;
    planKey: string;
    currentPeriodEnd: string;
    trialEndsAt: string | null;
    cancelAtPeriodEnd: boolean;
  } | null;
  modules: InstalledModuleSummary[];
  navigation: NavigationItem[];
  /** True when core served a last-known-good entitlement snapshot because billing-service was unreachable. */
  entitlementsDegraded: boolean;
}

export interface MeResponse {
  user: { id: string; name: string; email: string; image: string | null };
  platformRole: PlatformRole;
  emailVerified: boolean;
  /** True once a TOTP secret has been verified for the account (P11-4). */
  twoFactorEnabled: boolean;
}
