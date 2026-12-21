/**
 * Platform-admin contracts of core-api (docs/API-CONTRACTS.md §6.16): organizations, users, module status.
 * Billing admin contracts live in `billing/api.ts`. All lists use the [page] envelope.
 */
import { z } from 'zod';

import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX } from '../api/pagination.js';
import type { InstalledModuleSummary, MembershipStatus, OrganizationStatus } from '../auth/context.js';
import type { PlatformRole } from '../auth/permissions.js';

const pageQuery = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(PAGE_SIZE_DEFAULT),
};

const searchSchema = z.string().trim().min(1).max(100);

// ---- organizations ---------------------------------------------------------------------------------

export const ADMIN_ORGANIZATION_SORT_FIELDS = ['createdAt', '-createdAt', 'name', '-name'] as const;

/** GET /admin/organizations [page] */
export const adminListOrganizationsQuerySchema = z.strictObject({
  ...pageQuery,
  q: searchSchema.optional(),
  status: z.enum(['active', 'suspended', 'deleted']).optional(),
  sort: z.enum(ADMIN_ORGANIZATION_SORT_FIELDS).default('-createdAt'),
});
export type AdminListOrganizationsQuery = z.infer<typeof adminListOrganizationsQuerySchema>;

export interface AdminOrganizationSummary {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  status: OrganizationStatus;
  /** ACTIVE + SUSPENDED memberships. */
  memberCount: number;
  suspendedAt: string | null;
  suspendedReason: string | null;
  createdAt: string;
}

/** GET /admin/organizations/:orgId — account/installation metadata only, never tenant business data. */
export interface AdminOrganizationDetail extends AdminOrganizationSummary {
  createdById: string | null;
  updatedAt: string;
  modules: InstalledModuleSummary[];
}

/** POST /admin/organizations/:orgId/suspend */
export const adminSuspendOrganizationRequestSchema = z.strictObject({
  reason: z.string().trim().min(1, 'is required').max(500),
});
export type AdminSuspendOrganizationRequest = z.infer<typeof adminSuspendOrganizationRequestSchema>;

// ---- users -----------------------------------------------------------------------------------------

export const ADMIN_USER_SORT_FIELDS = ['createdAt', '-createdAt', 'name', '-name', 'email', '-email'] as const;

/** GET /admin/users [page] */
export const adminListUsersQuerySchema = z.strictObject({
  ...pageQuery,
  q: searchSchema.optional(),
  status: z.enum(['active', 'disabled']).optional(),
  platformRole: z.enum(['user', 'platform_support', 'platform_admin']).optional(),
  sort: z.enum(ADMIN_USER_SORT_FIELDS).default('-createdAt'),
});
export type AdminListUsersQuery = z.infer<typeof adminListUsersQuerySchema>;

export interface AdminUserSummary {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  platformRole: PlatformRole;
  disabledAt: string | null;
  createdAt: string;
}

export interface AdminUserDetail extends AdminUserSummary {
  memberships: {
    organizationId: string;
    organizationName: string;
    organizationSlug: string;
    status: MembershipStatus;
  }[];
}

// ---- modules ---------------------------------------------------------------------------------------

export const ADMIN_MODULE_STATUSES = ['active', 'deprecated', 'disabled'] as const;

/**
 * PATCH /admin/modules/:moduleKey — platform-wide switch. `disabled` (and `deprecated`) hide the module from
 * the org catalog and block new installs; existing installations keep running.
 */
export const adminUpdateModuleRequestSchema = z.strictObject({ status: z.enum(ADMIN_MODULE_STATUSES) });
export type AdminUpdateModuleRequest = z.infer<typeof adminUpdateModuleRequestSchema>;
