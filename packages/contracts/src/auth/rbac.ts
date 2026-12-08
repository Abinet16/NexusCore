/**
 * Membership, invitation, role, permission and override contracts (docs/API-CONTRACTS.md §6.4, §6.6–§6.8;
 * docs/AUTHORIZATION.md §2–§6). Zod request schemas are the single source of truth for validation
 * (nestjs-zod DTOs in core-api, forms in web). All request objects are strict (unknown keys → 400), so a
 * smuggled `organizationId` is rejected (MULTI-TENANCY §3).
 */
import { z } from 'zod';

import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX } from '../api/pagination.js';
import type {
  AuthorizationScope,
  InvitationStatus,
  MembershipStatus,
  OrganizationSummary,
  PermissionEffect,
  RoleSummary,
} from './context.js';
import { SYSTEM_ROLES } from './permissions.js';

// ---- shared building blocks ------------------------------------------------------------------------

/** Permission key: `<namespace>.<action>` (core) or `<module-key>.<resource>.<action>` (modules). */
export const PERMISSION_KEY_PATTERN = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9_-]*){1,2}$/;
export const permissionKeySchema = z.string().max(128).regex(PERMISSION_KEY_PATTERN, 'is not a permission key');

/** Custom role key: lower-case slug (letters, digits, `_`, `-`), 2–48 chars; system role keys are reserved. */
export const ROLE_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]*[a-z0-9]$/;
export const RESERVED_ROLE_KEYS: readonly string[] = Object.values(SYSTEM_ROLES);
export const roleKeySchema = z
  .string()
  .min(2)
  .max(48)
  .regex(ROLE_KEY_PATTERN, 'must be lower-case letters, digits, "_" or "-"')
  .refine((key) => !RESERVED_ROLE_KEYS.includes(key), 'is reserved for a system role');

/** Resource scope `(type, id)`; omitted = organization-wide (AUTHORIZATION §4). */
export const authorizationScopeSchema = z.strictObject({
  type: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z][a-z0-9._-]*$/, 'is not a resource type'),
  id: z.string().min(1).max(200),
});

const pageQuery = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(PAGE_SIZE_DEFAULT),
};

/** POST command routes that take no input still reject any body key (body smuggling → 400). */
export const emptyCommandRequestSchema = z.strictObject({});

// ---- members (MembershipsModule) ---------------------------------------------------------------------

export const MEMBERSHIP_STATUSES = ['active', 'suspended', 'removed'] as const satisfies readonly MembershipStatus[];
export const MEMBER_SORT_FIELDS = ['joinedAt', '-joinedAt', 'name', '-name', 'email', '-email'] as const;

/** GET /orgs/:orgId/members [page] — `status` defaults to active + suspended (removed only on request). */
export const listMembersQuerySchema = z.strictObject({
  ...pageQuery,
  q: z.string().trim().min(1).max(100).optional(),
  status: z.enum(MEMBERSHIP_STATUSES).optional(),
  roleId: z.uuid().optional(),
  sort: z.enum(MEMBER_SORT_FIELDS).default('joinedAt'),
});
export type ListMembersQuery = z.infer<typeof listMembersQuerySchema>;

export const suspendMemberRequestSchema = z.strictObject({
  reason: z.string().trim().min(1).max(500).optional(),
});
export type SuspendMemberRequest = z.infer<typeof suspendMemberRequestSchema>;

export interface MemberRoleAssignment {
  id: string;
  role: RoleSummary;
  scope: AuthorizationScope;
  assignedById: string | null;
  assignedAt: string;
}

export interface Member {
  id: string;
  user: { id: string; name: string; email: string; image: string | null };
  status: MembershipStatus;
  joinedAt: string;
  roles: MemberRoleAssignment[];
}

export interface PermissionOverride {
  id: string;
  membershipId: string;
  permissionKey: string;
  effect: PermissionEffect;
  scope: AuthorizationScope;
  reason: string | null;
  expiresAt: string | null;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MemberDetail extends Member {
  invitedById: string | null;
  suspendedAt: string | null;
  removedAt: string | null;
  overrides: PermissionOverride[];
}

// ---- invitations (InvitationsModule) -----------------------------------------------------------------

export const INVITATION_STATUSES = [
  'pending',
  'accepted',
  'revoked',
  'expired',
] as const satisfies readonly InvitationStatus[];
export const INVITATION_MESSAGE_MAX_LENGTH = 500;
export const INVITATION_MAX_ROLES = 10;
/** Default lifetime of an invitation (`invitations.ttl_days`, AUTHORIZATION §1.4). */
export const INVITATION_DEFAULT_TTL_DAYS = 7;

export const createInvitationRequestSchema = z.strictObject({
  email: z
    .email()
    .max(320)
    .transform((e) => e.toLowerCase()),
  roleIds: z.array(z.uuid()).min(1).max(INVITATION_MAX_ROLES),
  message: z.string().trim().min(1).max(INVITATION_MESSAGE_MAX_LENGTH).optional(),
});
export type CreateInvitationRequest = z.infer<typeof createInvitationRequestSchema>;

export const listInvitationsQuerySchema = z.strictObject({
  ...pageQuery,
  status: z.enum(INVITATION_STATUSES).optional(),
});
export type ListInvitationsQuery = z.infer<typeof listInvitationsQuerySchema>;

/** POST /invitations/accept|decline — the raw token from the email link (never stored server-side). */
export const invitationTokenRequestSchema = z.strictObject({
  token: z
    .string()
    .min(20)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/, 'is not an invitation token'),
});
export type InvitationTokenRequest = z.infer<typeof invitationTokenRequestSchema>;

/** Admin view (no token, ever). */
export interface Invitation {
  id: string;
  email: string;
  status: InvitationStatus;
  roles: RoleSummary[];
  message: string | null;
  invitedById: string;
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
}

/** GET /public/invitations/:token — safe preview for the acceptance page. */
export interface InvitationPreview {
  organization: { name: string; logoUrl: string | null };
  inviterName: string;
  /** Masked, e.g. `j***@example.com`. */
  email: string;
  expiresAt: string;
}

export interface AcceptInvitationResponse {
  organization: OrganizationSummary;
  membershipId: string;
}

// ---- roles & permissions (RolesModule / PermissionsModule) ------------------------------------------

export const ROLE_NAME_MAX_LENGTH = 100;
export const ROLE_DESCRIPTION_MAX_LENGTH = 500;
export const ROLE_MAX_PERMISSIONS = 500;

const permissionKeysSchema = z
  .array(permissionKeySchema)
  .max(ROLE_MAX_PERMISSIONS)
  .transform((keys) => [...new Set(keys)].sort());

export const listRolesQuerySchema = z.strictObject({
  ...pageQuery,
  type: z.enum(['system', 'custom']).optional(),
});
export type ListRolesQuery = z.infer<typeof listRolesQuerySchema>;

export const createRoleRequestSchema = z.strictObject({
  key: roleKeySchema,
  name: z.string().trim().min(1).max(ROLE_NAME_MAX_LENGTH),
  description: z.string().trim().max(ROLE_DESCRIPTION_MAX_LENGTH).optional(),
  permissionKeys: permissionKeysSchema,
});
export type CreateRoleRequest = z.infer<typeof createRoleRequestSchema>;

export const updateRoleRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(ROLE_NAME_MAX_LENGTH).optional(),
    description: z.string().trim().max(ROLE_DESCRIPTION_MAX_LENGTH).nullable().optional(),
  })
  .refine((v) => v.name !== undefined || v.description !== undefined, 'at least one field is required');
export type UpdateRoleRequest = z.infer<typeof updateRoleRequestSchema>;

export const setRolePermissionsRequestSchema = z.strictObject({ permissionKeys: permissionKeysSchema });
export type SetRolePermissionsRequest = z.infer<typeof setRolePermissionsRequestSchema>;

export const deleteRoleQuerySchema = z.strictObject({ reassignToRoleId: z.uuid().optional() });
export type DeleteRoleQuery = z.infer<typeof deleteRoleQuerySchema>;

export const assignRoleRequestSchema = z.strictObject({
  roleId: z.uuid(),
  scope: authorizationScopeSchema.optional(),
});
export type AssignRoleRequest = z.infer<typeof assignRoleRequestSchema>;

export const upsertOverrideRequestSchema = z.strictObject({
  permissionKey: permissionKeySchema,
  effect: z.enum(['allow', 'deny']),
  scope: authorizationScopeSchema.optional(),
  reason: z.string().trim().min(1).max(500).optional(),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
});
export type UpsertOverrideRequest = z.infer<typeof upsertOverrideRequestSchema>;

export interface Role {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  /** For `owner`: every permission valid in the organization (computed, AUTHORIZATION §3.1). */
  permissionKeys: string[];
  /** Assignments held by ACTIVE or SUSPENDED memberships of this organization. */
  memberCount: number;
}

export interface PermissionDefinition {
  key: string;
  description: string;
  group: string;
  /** `null` for core permissions. */
  moduleKey: string | null;
  scopableResourceTypes: string[];
}

/** Codes in `error.meta.rule` for 422 / 409 RBAC answers (UI copy mapping). */
export const RBAC_RULES = {
  LAST_OWNER: 'last_owner',
  OWNER_ONLY: 'owner_only',
  SELF_MODIFICATION: 'self_modification',
  OWNER_OVERRIDE: 'owner_override',
  SYSTEM_ROLE_IMMUTABLE: 'system_role_immutable',
  UNKNOWN_PERMISSION: 'unknown_permission',
  UNKNOWN_ROLE: 'unknown_role',
  INVALID_SCOPE: 'invalid_scope',
  INVITATION_EMAIL_MISMATCH: 'invitation_email_mismatch',
  ALREADY_MEMBER: 'already_member',
} as const;
export type RbacRule = (typeof RBAC_RULES)[keyof typeof RBAC_RULES];
