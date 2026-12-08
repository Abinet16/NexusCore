/** Display helpers for roles, scopes and permission keys. */
import { type AuthorizationScope, ORGANIZATION_SCOPE_TYPE, type RoleSummary, SYSTEM_ROLES } from '@nexuscore/contracts';

/** `null` for the organization-wide scope, else `type:id`. */
export const scopeLabel = (scope: AuthorizationScope): string | null =>
  scope.type === ORGANIZATION_SCOPE_TYPE ? null : `${scope.type}:${scope.id}`;

export const hasOwnerRole = (roles: readonly Pick<RoleSummary, 'key' | 'isSystem'>[]) =>
  roles.some((role) => role.isSystem && role.key === SYSTEM_ROLES.OWNER);

/** Namespace of a permission key (`members.read` → `members`, `crm.deal.read` → `crm`). */
export const permissionNamespace = (key: string) => key.split('.')[0] ?? key;

export const formatDateTime = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

export const formatDate = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso));
