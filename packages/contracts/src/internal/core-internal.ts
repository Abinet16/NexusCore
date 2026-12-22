/**
 * core-api internal API (consumed by billing-service and worker). Base: /internal/v1 on :4100.
 */
import { z } from 'zod';

import type { MembershipStatus, OrganizationStatus } from '../auth/context.js';
import type { PermissionKey, PlatformRole, SystemRoleKey } from '../auth/permissions.js';

/** POST /internal/v1/authz/resolve — scope authz:resolve */
export interface ResolvePrincipalRequest {
  /** Raw `Cookie` header from the end-user request (Better Auth session cookie). */
  cookieHeader: string;
  /** When present, membership + permissions for this org are resolved. */
  organizationId?: string;
}

export const resolvePrincipalRequestSchema = z.strictObject({
  cookieHeader: z.string().max(16_384),
  organizationId: z.string().max(64).optional(),
});

/** Compiled permission set for one membership (same structure core caches). */
export interface CompiledPermissionSet {
  orgGrants: PermissionKey[];
  orgDenies: PermissionKey[];
  /** [permission, scopeType, scopeId] */
  scopedGrants: [PermissionKey, string, string][];
  scopedDenies: [PermissionKey, string, string][];
  /** Earliest override expiry (ISO) — caches must not outlive it. */
  nextExpiry: string | null;
}

export type ResolvePrincipalResponse =
  | { authenticated: false }
  | {
      authenticated: true;
      user: {
        id: string;
        email: string;
        name: string;
        emailVerified: boolean;
        platformRole: PlatformRole;
        /** Account has verified 2FA (P11-4); absent = unknown/false for older core versions. */
        twoFactorEnabled?: boolean;
      };
      /** SHA-256 of the session token, used as cache key component and revocation key. */
      sessionTokenHash: string;
      /** Per-user version (bumped on disable / revoke-all / platform role change). */
      userVersion: number;
      organization?: {
        id: string;
        status: OrganizationStatus;
        authzVersion: number;
        /** Organization setting `security.require_2fa` (P11-4). */
        requireTwoFactor?: boolean;
        membership: {
          id: string;
          status: MembershipStatus;
          roleKeys: (SystemRoleKey | (string & {}))[];
          isOwner: boolean;
        } | null; // null => not an active member (caller returns 403 NOT_A_MEMBER / 404)
        permissions: CompiledPermissionSet | null;
      } | null; // null => organization not found or deleted
    };

/** GET /internal/v1/organizations/:orgId — scope organizations:read */
export interface InternalOrganizationSummary {
  id: string;
  name: string;
  slug: string;
  status: OrganizationStatus;
  createdAt: string;
}

/** GET /internal/v1/organizations/:orgId/usage-gauges — scope organizations:read
 *  Current gauge values for LIMIT features measured in core (members incl. pending invitations,
 *  installed modules, module-provided gauges such as limit.projects). */
export interface UsageGaugesResponse {
  organizationId: string;
  measuredAt: string;
  gauges: Record<string, number>;
}

/** GET /internal/v1/organizations/:orgId/billing-contacts — scope organizations:read */
export interface BillingContactsResponse {
  organizationId: string;
  contacts: { userId: string; email: string; name: string }[];
}
