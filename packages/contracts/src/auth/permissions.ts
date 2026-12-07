/**
 * Core permission catalog, system roles and platform roles.
 * See docs/AUTHORIZATION.md §3. Module permissions come from module manifests
 * and must be prefixed with `<moduleId>.`.
 */

export const CORE_PERMISSIONS = {
  ORGANIZATION_READ: 'organization.read',
  ORGANIZATION_UPDATE: 'organization.update',
  ORGANIZATION_TRANSFER: 'organization.transfer',
  ORGANIZATION_DELETE: 'organization.delete',
  MEMBERS_READ: 'members.read',
  MEMBERS_CREATE: 'members.create',
  MEMBERS_UPDATE: 'members.update',
  MEMBERS_DELETE: 'members.delete',
  ROLES_READ: 'roles.read',
  ROLES_MANAGE: 'roles.manage',
  ROLES_ASSIGN: 'roles.assign',
  BILLING_READ: 'billing.read',
  BILLING_MANAGE: 'billing.manage',
  MODULES_READ: 'modules.read',
  MODULES_INSTALL: 'modules.install',
  MODULES_MANAGE: 'modules.manage',
  AUDIT_READ: 'audit.read',
  SETTINGS_READ: 'settings.read',
  SETTINGS_MANAGE: 'settings.manage',
} as const;

export type CorePermissionKey = (typeof CORE_PERMISSIONS)[keyof typeof CORE_PERMISSIONS];

/** Any permission key: core or module-contributed (`<moduleId>.<resource>.<action>`). */
export type PermissionKey = CorePermissionKey | `${string}.${string}.${string}`;

export interface CorePermissionDefinition {
  key: CorePermissionKey;
  group: 'Organization' | 'Members' | 'Access' | 'Billing' | 'Modules' | 'Audit' | 'Settings';
  description: string;
}

export const CORE_PERMISSION_DEFINITIONS: readonly CorePermissionDefinition[] = [
  { key: 'organization.read', group: 'Organization', description: 'View organization profile' },
  { key: 'organization.update', group: 'Organization', description: 'Edit name, slug, logo' },
  { key: 'organization.transfer', group: 'Organization', description: 'Transfer ownership (owner role only)' },
  { key: 'organization.delete', group: 'Organization', description: 'Delete organization (owner role only)' },
  { key: 'members.read', group: 'Members', description: 'List members and invitations' },
  { key: 'members.create', group: 'Members', description: 'Invite members, resend/revoke invitations' },
  { key: 'members.update', group: 'Members', description: 'Suspend/reactivate members' },
  { key: 'members.delete', group: 'Members', description: 'Remove members' },
  { key: 'roles.read', group: 'Access', description: 'View roles, permissions, assignments, overrides' },
  { key: 'roles.manage', group: 'Access', description: 'Create/edit/delete custom roles' },
  { key: 'roles.assign', group: 'Access', description: 'Assign/unassign roles, manage direct overrides' },
  { key: 'billing.read', group: 'Billing', description: 'View subscription, invoices, payments, usage' },
  {
    key: 'billing.manage',
    group: 'Billing',
    description: 'Change plan, checkout, cancel, payment methods, billing profile',
  },
  { key: 'modules.read', group: 'Modules', description: 'View catalog and installed modules' },
  { key: 'modules.install', group: 'Modules', description: 'Install / uninstall modules' },
  { key: 'modules.manage', group: 'Modules', description: 'Activate/deactivate/configure installed modules' },
  { key: 'audit.read', group: 'Audit', description: 'View/export audit logs' },
  { key: 'settings.read', group: 'Settings', description: 'View organization settings' },
  { key: 'settings.manage', group: 'Settings', description: 'Change organization settings' },
];

/** Namespaces modules may not use for their permission keys. */
export const RESERVED_PERMISSION_NAMESPACES = [
  'organization',
  'members',
  'roles',
  'billing',
  'modules',
  'audit',
  'settings',
  'platform',
] as const;

export const SYSTEM_ROLES = {
  OWNER: 'owner',
  ADMIN: 'admin',
  BILLING_MANAGER: 'billing_manager',
  MEMBER: 'member',
} as const;

export type SystemRoleKey = (typeof SYSTEM_ROLES)[keyof typeof SYSTEM_ROLES];

/**
 * Core grants of system roles. `owner` = ALL permissions active in the org (computed at
 * resolution time, never stored). Module default grants are added from manifests.
 */
export const SYSTEM_ROLE_GRANTS: Readonly<Record<Exclude<SystemRoleKey, 'owner'>, readonly CorePermissionKey[]>> = {
  admin: [
    'organization.read',
    'organization.update',
    'members.read',
    'members.create',
    'members.update',
    'members.delete',
    'roles.read',
    'roles.manage',
    'roles.assign',
    'billing.read',
    'modules.read',
    'modules.install',
    'modules.manage',
    'audit.read',
    'settings.read',
    'settings.manage',
  ],
  billing_manager: ['organization.read', 'members.read', 'billing.read', 'billing.manage', 'settings.read'],
  member: ['organization.read', 'members.read', 'modules.read'],
};

/** Platform roles (users.platform_role) — separate from tenant RBAC. */
export const PLATFORM_ROLES = ['user', 'platform_support', 'platform_admin'] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export const PLATFORM_PERMISSIONS = {
  ORGANIZATIONS_READ: 'platform.organizations.read',
  ORGANIZATIONS_MANAGE: 'platform.organizations.manage',
  USERS_READ: 'platform.users.read',
  USERS_MANAGE: 'platform.users.manage',
  BILLING_READ: 'platform.billing.read',
  BILLING_MANAGE: 'platform.billing.manage',
  MODULES_READ: 'platform.modules.read',
  MODULES_MANAGE: 'platform.modules.manage',
  SETTINGS_READ: 'platform.settings.read',
  SETTINGS_MANAGE: 'platform.settings.manage',
  AUDIT_READ: 'platform.audit.read',
  SYSTEM_READ: 'platform.system.read',
} as const;

export type PlatformPermissionKey = (typeof PLATFORM_PERMISSIONS)[keyof typeof PLATFORM_PERMISSIONS];

const PLATFORM_READ_PERMISSIONS: readonly PlatformPermissionKey[] = [
  'platform.organizations.read',
  'platform.users.read',
  'platform.billing.read',
  'platform.modules.read',
  'platform.settings.read',
  'platform.audit.read',
  'platform.system.read',
];

export const PLATFORM_ROLE_GRANTS: Readonly<Record<PlatformRole, readonly PlatformPermissionKey[]>> = {
  user: [],
  platform_support: PLATFORM_READ_PERMISSIONS,
  platform_admin: [
    ...PLATFORM_READ_PERMISSIONS,
    'platform.organizations.manage',
    'platform.users.manage',
    'platform.billing.manage',
    'platform.modules.manage',
    'platform.settings.manage',
  ],
};
