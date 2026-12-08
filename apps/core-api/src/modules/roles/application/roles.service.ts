/**
 * RolesService (P4-6): custom roles CRUD and role assignments (scoped), with the anti-escalation rules of
 * AUTHORIZATION §6 — grant ceiling, owner-only `owner` role, no self-modification, system roles immutable
 * (409), last owner kept. Every mutation is an AuthzChangeService unit of work (authz_version++, audit with
 * before/after, outbox, post-commit `authz:ver`).
 * `flag.custom_roles` is enforced on create / update / permissions by `@RequireFeature` (EntitlementGuard, P5-4);
 * deleting custom roles stays possible after a downgrade.
 */
import { Injectable } from '@nestjs/common';
import {
  type AssignRoleRequest,
  type CreateRoleRequest,
  type ListRolesQuery,
  type MemberRoleAssignment,
  ORGANIZATION_SCOPE_TYPE,
  type Role,
  type SetRolePermissionsRequest,
  SYSTEM_ROLES,
  type UpdateRoleRequest,
} from '@nexuscore/contracts';
import { AppException, paginated, type PaginatedResult } from '@nexuscore/service-kit';

import type { CoreTx } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import type { RequestTenant } from '../../auth/auth.types.js';
import { AccessPolicy } from '../../authorization/application/access-policy.service.js';
import { AuthorizationService } from '../../authorization/application/authorization.service.js';
import { AuthzChangeService } from '../../authorization/application/authz-change.service.js';
import type { PermissionCatalog } from '../../authorization/domain/permission-set.js';
import { rbacErrors } from '../../authorization/domain/rbac-errors.js';
import { AuthorizationRepository } from '../../authorization/infrastructure/authorization.repository.js';
import { toAssignment } from '../../memberships/domain/member.mapper.js';
import { type RoleRecord, RolesRepository } from '../infrastructure/roles.repository.js';

const isUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';
const isOwnerRole = (r: { key: string; isSystem: boolean }) => r.isSystem && r.key === SYSTEM_ROLES.OWNER;

@Injectable()
export class RolesService {
  constructor(
    private readonly roles: RolesRepository,
    private readonly authzRows: AuthorizationRepository,
    private readonly policy: AccessPolicy,
    private readonly authz: AuthorizationService,
    private readonly changes: AuthzChangeService,
    private readonly audit: AuditService,
  ) {}

  private toRole(row: RoleRecord, catalog: PermissionCatalog, memberCount: number): Role {
    return {
      id: row.id,
      key: row.key,
      name: row.name,
      description: row.description,
      isSystem: row.isSystem,
      permissionKeys: isOwnerRole(row)
        ? [...catalog.keys()].sort()
        : row.permissions
            .map((p) => p.permission.key)
            .filter((k) => catalog.has(k))
            .sort(),
      memberCount,
    };
  }

  private async present(tenant: RequestTenant, rows: RoleRecord[]): Promise<Role[]> {
    const [catalog, counts] = await Promise.all([
      this.authz.catalog(tenant),
      this.roles.memberCounts(
        tenant,
        rows.map((r) => r.id),
      ),
    ]);
    return rows.map((r) => this.toRole(r, catalog, counts.get(r.id) ?? 0));
  }

  async list(tenant: RequestTenant, query: ListRolesQuery): Promise<PaginatedResult<Role>> {
    const { rows, total } = await this.roles.list(tenant, query);
    return paginated(await this.present(tenant, rows), {
      type: 'page',
      page: query.page,
      pageSize: query.pageSize,
      totalItems: total,
      totalPages: Math.ceil(total / query.pageSize),
    });
  }

  async get(tenant: RequestTenant, roleId: string): Promise<Role> {
    const row = await this.roles.find(tenant, roleId);
    if (!row) throw rbacErrors.roleNotFound();
    return (await this.present(tenant, [row]))[0]!;
  }

  /** Every key must be valid in the org (core + ACTIVE modules) — 422 unknown_permission otherwise. */
  private async assertKnown(tenant: RequestTenant, keys: readonly string[]): Promise<void> {
    const catalog = await this.authz.catalog(tenant);
    const unknown = keys.find((k) => !catalog.has(k));
    if (unknown) throw rbacErrors.unknownPermission(unknown);
  }

  /** A custom role of this org; system roles → 409, unknown / other tenant → 404. */
  private async customRole(tenant: RequestTenant, roleId: string, tx?: CoreTx): Promise<RoleRecord> {
    const row = await this.roles.find(tenant, roleId, tx);
    if (!row) throw rbacErrors.roleNotFound();
    if (row.isSystem) throw rbacErrors.systemRoleImmutable();
    return row;
  }

  async create(actor: RequestTenant, input: CreateRoleRequest): Promise<Role> {
    await this.assertKnown(actor, input.permissionKeys);
    await this.policy.assertCanGrant(actor, input.permissionKeys);
    try {
      const row = await this.changes.run(actor.organizationId, async ({ tx }) => {
        const created = await this.roles.create(
          actor,
          { key: input.key, name: input.name, description: input.description ?? null, createdById: actor.userId },
          input.permissionKeys,
          tx,
        );
        await this.record(tx, actor, 'role.created', 'role', created.id, {
          after: { key: created.key, name: created.name, permissionKeys: input.permissionKeys },
        });
        return created;
      });
      return (await this.present(actor, [row]))[0]!;
    } catch (error) {
      if (isUniqueViolation(error))
        throw new AppException('CONFLICT', 'A role with this key already exists.', { meta: { field: 'key' } });
      throw error;
    }
  }

  async update(actor: RequestTenant, roleId: string, input: UpdateRoleRequest): Promise<Role> {
    const row = await this.changes.run(actor.organizationId, async ({ tx }) => {
      const before = await this.customRole(actor, roleId, tx);
      const after = await this.roles.update(
        actor,
        roleId,
        {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
        },
        tx,
      );
      if (!after) throw rbacErrors.roleNotFound();
      await this.record(tx, actor, 'role.updated', 'role', roleId, {
        before: { name: before.name, description: before.description },
        after: { name: after.name, description: after.description },
      });
      return after;
    });
    return (await this.present(actor, [row]))[0]!;
  }

  async setPermissions(actor: RequestTenant, roleId: string, input: SetRolePermissionsRequest): Promise<Role> {
    await this.assertKnown(actor, input.permissionKeys);
    const current = await this.customRole(actor, roleId);
    const beforeKeys = current.permissions.map((p) => p.permission.key).sort();
    // grant ceiling on what is being added (removing grants never escalates)
    await this.policy.assertCanGrant(
      actor,
      input.permissionKeys.filter((k) => !beforeKeys.includes(k)),
    );
    const row = await this.changes.run(actor.organizationId, async ({ tx }) => {
      const before = await this.customRole(actor, roleId, tx);
      await this.roles.replacePermissions(actor, roleId, input.permissionKeys, tx);
      await this.record(tx, actor, 'role.permissions_replaced', 'role', roleId, {
        before: { permissionKeys: before.permissions.map((p) => p.permission.key).sort() },
        after: { permissionKeys: input.permissionKeys },
      });
      return (await this.roles.find(actor, roleId, tx))!;
    });
    return (await this.present(actor, [row]))[0]!;
  }

  async delete(actor: RequestTenant, roleId: string, reassignToRoleId?: string): Promise<void> {
    await this.customRole(actor, roleId);
    let target: Awaited<ReturnType<AuthorizationRepository['findAssignableRoles']>>[number] | undefined;
    if (reassignToRoleId) {
      if (reassignToRoleId === roleId) throw rbacErrors.unknownRole(reassignToRoleId);
      [target] = await this.authzRows.findAssignableRoles(actor.organizationId, [reassignToRoleId]);
      if (!target) throw rbacErrors.unknownRole(reassignToRoleId);
      await this.policy.assertCanGrantRoles(actor, [target]);
    }
    await this.changes.run(actor.organizationId, async ({ tx }) => {
      const before = await this.customRole(actor, roleId, tx);
      const assignments = await this.roles.assignmentsOfRole(actor, roleId, tx);
      if (target && assignments.some((a) => a.membershipId === actor.membershipId)) throw rbacErrors.selfModification();
      const reassigned = target ? await this.roles.reassign(actor, roleId, target.id, actor.userId, tx) : 0;
      if (!(await this.roles.delete(actor, roleId, tx))) throw rbacErrors.roleNotFound();
      await this.policy.assertOwnerRemains(actor, tx);
      await this.record(tx, actor, 'role.deleted', 'role', roleId, {
        before: { key: before.key, name: before.name, permissionKeys: before.permissions.map((p) => p.permission.key) },
        removedAssignments: assignments.length,
        reassignedTo: target?.key ?? null,
        reassigned,
      });
    });
  }

  // ---- assignments ------------------------------------------------------------------------------------

  async listAssignments(tenant: RequestTenant, membershipId: string): Promise<MemberRoleAssignment[]> {
    await this.policy.targetMembership(tenant, membershipId);
    return (await this.roles.listAssignments(tenant, membershipId)).map(toAssignment);
  }

  async assign(actor: RequestTenant, membershipId: string, input: AssignRoleRequest): Promise<MemberRoleAssignment> {
    const [role] = await this.authzRows.findAssignableRoles(actor.organizationId, [input.roleId]);
    if (!role) throw rbacErrors.unknownRole(input.roleId);
    const scope = input.scope ?? { type: ORGANIZATION_SCOPE_TYPE, id: actor.organizationId };
    if (scope.type === ORGANIZATION_SCOPE_TYPE) {
      if (scope.id !== actor.organizationId) throw rbacErrors.invalidScope(scope.type);
    } else {
      // resource scope: the owner role is org-wide only; some permission of the role must be scopable to it
      const catalog = await this.authz.catalog(actor);
      if (isOwnerRole(role) || !role.permissionKeys.some((k) => catalog.get(k)?.includes(scope.type)))
        throw rbacErrors.invalidScope(scope.type);
    }
    await this.policy.targetMembership(actor, membershipId);
    this.policy.assertNotSelf(actor, membershipId);
    await this.policy.assertCanGrantRoles(actor, [role]);
    try {
      return await this.changes.run(actor.organizationId, async ({ tx }) => {
        const target = await this.policy.targetMembership(actor, membershipId, tx);
        const created = await this.roles.createAssignment(
          actor,
          {
            membershipId: target.id,
            roleId: role.id,
            scopeType: scope.type,
            scopeId: scope.id,
            assignedById: actor.userId,
          },
          tx,
        );
        await this.record(tx, actor, 'membership.role_assigned', 'membership', membershipId, {
          after: { assignmentId: created.id, roleKey: role.key, scope },
        });
        return toAssignment(created);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppException('CONFLICT', 'This role is already assigned at this scope.');
      throw error;
    }
  }

  async unassign(actor: RequestTenant, membershipId: string, assignmentId: string): Promise<void> {
    await this.changes.run(actor.organizationId, async ({ tx }) => {
      await this.policy.targetMembership(actor, membershipId, tx);
      const assignment = await this.roles.findAssignment(actor, membershipId, assignmentId, tx);
      if (!assignment) throw new AppException('NOT_FOUND', 'Role assignment not found.');
      this.policy.assertNotSelf(actor, membershipId);
      if (isOwnerRole(assignment.role)) await this.policy.assertActorIsOwner(actor, tx);
      await this.roles.deleteAssignment(actor, assignmentId, tx);
      await this.policy.assertOwnerRemains(actor, tx);
      await this.record(tx, actor, 'membership.role_unassigned', 'membership', membershipId, {
        before: {
          assignmentId,
          roleKey: assignment.role.key,
          scope: { type: assignment.scopeType, id: assignment.scopeId },
        },
      });
    });
  }

  private record(
    tx: CoreTx,
    actor: RequestTenant,
    action: string,
    resourceType: string,
    resourceId: string,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record(tx, {
      organizationId: actor.organizationId,
      actor: { type: 'USER', userId: actor.userId, membershipId: actor.membershipId },
      action,
      resource: { type: resourceType, id: resourceId },
      metadata,
    });
  }
}
