/** Stable RBAC error answers (API-CONTRACTS §3, AUTHORIZATION §6); `meta.rule` values from RBAC_RULES. */
import { RBAC_RULES } from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';

export const rbacErrors = {
  lastOwner: () =>
    new AppException('BUSINESS_RULE_VIOLATION', 'An organization must keep at least one active owner.', {
      meta: { rule: RBAC_RULES.LAST_OWNER },
    }),
  ownerOnly: () =>
    new AppException('PRIVILEGE_ESCALATION', 'Only an owner can do this.', { meta: { rule: RBAC_RULES.OWNER_ONLY } }),
  escalation: (permission: string) =>
    new AppException('PRIVILEGE_ESCALATION', 'You cannot grant a permission you do not hold.', {
      meta: { permission },
    }),
  selfModification: () =>
    new AppException('BUSINESS_RULE_VIOLATION', 'You cannot change your own access.', {
      meta: { rule: RBAC_RULES.SELF_MODIFICATION },
    }),
  ownerOverride: () =>
    new AppException('BUSINESS_RULE_VIOLATION', 'Owner memberships cannot have permission overrides.', {
      meta: { rule: RBAC_RULES.OWNER_OVERRIDE },
    }),
  systemRoleImmutable: () =>
    new AppException('CONFLICT', 'System roles cannot be changed.', {
      meta: { rule: RBAC_RULES.SYSTEM_ROLE_IMMUTABLE },
    }),
  unknownPermission: (permission: string) =>
    new AppException('BUSINESS_RULE_VIOLATION', 'Unknown permission.', {
      meta: { rule: RBAC_RULES.UNKNOWN_PERMISSION, permission },
    }),
  invalidScope: (scopeType: string) =>
    new AppException('BUSINESS_RULE_VIOLATION', 'This scope cannot be used here.', {
      meta: { rule: RBAC_RULES.INVALID_SCOPE, scopeType },
    }),
  unknownRole: (roleId: string) =>
    new AppException('BUSINESS_RULE_VIOLATION', 'Unknown role.', { meta: { rule: RBAC_RULES.UNKNOWN_ROLE, roleId } }),
  memberNotFound: () => new AppException('NOT_FOUND', 'Member not found.'),
  roleNotFound: () => new AppException('NOT_FOUND', 'Role not found.'),
} as const;
