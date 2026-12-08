/**
 * Organization request/response contracts (docs/API-CONTRACTS.md §6.3, §6.5; docs/SECURITY.md §3.4).
 * Zod schemas are the single source of truth for validation (nestjs-zod DTOs in core-api, forms in web).
 */
import { z } from 'zod';

import type { OrganizationStatus, RoleSummary } from '../auth/context.js';

/** Slug rule (SECURITY §3.4): lower-case alphanumerics separated by single hyphens, 3–48 chars. */
export const ORGANIZATION_SLUG_PATTERN = /^[a-z0-9](-?[a-z0-9])*$/;
export const ORGANIZATION_SLUG_MIN_LENGTH = 3;
export const ORGANIZATION_SLUG_MAX_LENGTH = 48;
export const ORGANIZATION_NAME_MAX_LENGTH = 100;

/**
 * Slugs that would collide with web routes or read as official/system names (`/o/[orgSlug]` is the UI
 * segment, but slugs also appear in emails and admin views).
 */
export const RESERVED_ORGANIZATION_SLUGS: readonly string[] = [
  'admin',
  'administrator',
  'api',
  'app',
  'auth',
  'billing',
  'dashboard',
  'help',
  'internal',
  'invitations',
  'login',
  'logout',
  'me',
  'new',
  'nexuscore',
  'null',
  'orgs',
  'organizations',
  'platform',
  'pricing',
  'register',
  'root',
  'select-organization',
  'settings',
  'signin',
  'signup',
  'status',
  'support',
  'system',
  'undefined',
  'www',
];

export const organizationSlugSchema = z
  .string()
  .min(ORGANIZATION_SLUG_MIN_LENGTH, `must be at least ${ORGANIZATION_SLUG_MIN_LENGTH} characters`)
  .max(ORGANIZATION_SLUG_MAX_LENGTH, `must be at most ${ORGANIZATION_SLUG_MAX_LENGTH} characters`)
  .regex(ORGANIZATION_SLUG_PATTERN, 'must be lower-case letters, digits and single hyphens')
  .refine((slug) => !RESERVED_ORGANIZATION_SLUGS.includes(slug), 'is reserved');

export const organizationNameSchema = z
  .string()
  .trim()
  .min(1, 'is required')
  .max(ORGANIZATION_NAME_MAX_LENGTH, `must be at most ${ORGANIZATION_NAME_MAX_LENGTH} characters`);

/** POST /api/v1/orgs — `slug` is derived from `name` when omitted. Unknown keys are rejected. */
export const createOrganizationRequestSchema = z.strictObject({
  name: organizationNameSchema,
  slug: organizationSlugSchema.optional(),
});
export type CreateOrganizationRequest = z.infer<typeof createOrganizationRequestSchema>;

/** PATCH /api/v1/orgs/:orgId — at least one field. `logoUrl: null` clears the logo. */
export const updateOrganizationRequestSchema = z
  .strictObject({
    name: organizationNameSchema.optional(),
    slug: organizationSlugSchema.optional(),
    logoUrl: z
      .url({ protocol: /^https$/ })
      .max(2048)
      .nullable()
      .optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'at least one field is required');
export type UpdateOrganizationRequest = z.infer<typeof updateOrganizationRequestSchema>;

/** Organization resource (GET/PATCH /orgs/:orgId, POST /orgs). */
export interface Organization {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  status: OrganizationStatus;
  createdAt: string;
  updatedAt: string;
}

/** GET /api/v1/me/organizations item (ACTIVE memberships only). */
export interface MyOrganization {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  status: OrganizationStatus;
  membershipId: string;
  roles: RoleSummary[];
}
