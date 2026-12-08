/** DB rows → API shapes (API-CONTRACTS §1: lower-case enums, ISO timestamps). */
import type {
  Member,
  MemberDetail,
  MemberRoleAssignment,
  MembershipStatus,
  PermissionEffect,
  PermissionOverride,
} from '@nexuscore/contracts';

export interface AssignmentRecord {
  id: string;
  scopeType: string;
  scopeId: string;
  assignedById: string | null;
  createdAt: Date;
  role: { id: string; key: string; name: string; isSystem: boolean };
}

export interface OverrideRecord {
  id: string;
  membershipId: string;
  effect: 'ALLOW' | 'DENY';
  scopeType: string;
  scopeId: string;
  reason: string | null;
  expiresAt: Date | null;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
  permission: { key: string };
}

export interface MemberRecord {
  id: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'REMOVED';
  joinedAt: Date;
  user: { id: string; name: string; email: string; image: string | null };
  roles: AssignmentRecord[];
}

export interface MemberDetailRecord extends MemberRecord {
  invitedById: string | null;
  suspendedAt: Date | null;
  removedAt: Date | null;
  overrides: OverrideRecord[];
}

export const toAssignment = (a: AssignmentRecord): MemberRoleAssignment => ({
  id: a.id,
  role: { id: a.role.id, key: a.role.key, name: a.role.name, isSystem: a.role.isSystem },
  scope: { type: a.scopeType, id: a.scopeId },
  assignedById: a.assignedById,
  assignedAt: a.createdAt.toISOString(),
});

export const toOverride = (o: OverrideRecord): PermissionOverride => ({
  id: o.id,
  membershipId: o.membershipId,
  permissionKey: o.permission.key,
  effect: o.effect.toLowerCase() as PermissionEffect,
  scope: { type: o.scopeType, id: o.scopeId },
  reason: o.reason,
  expiresAt: o.expiresAt?.toISOString() ?? null,
  createdById: o.createdById,
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});

export const toMember = (m: MemberRecord): Member => ({
  id: m.id,
  user: m.user,
  status: m.status.toLowerCase() as MembershipStatus,
  joinedAt: m.joinedAt.toISOString(),
  roles: m.roles.map(toAssignment),
});

export const toMemberDetail = (m: MemberDetailRecord): MemberDetail => ({
  ...toMember(m),
  invitedById: m.invitedById,
  suspendedAt: m.suspendedAt?.toISOString() ?? null,
  removedAt: m.removedAt?.toISOString() ?? null,
  overrides: m.overrides.map(toOverride),
});
