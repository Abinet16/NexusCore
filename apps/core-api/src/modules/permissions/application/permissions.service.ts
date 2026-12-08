/**
 * PermissionsService (P4-6): the permission catalog of an org and direct membership overrides
 * (ALLOW / DENY, optional resource scope and expiry). Rules (AUTHORIZATION §6): ALLOW is subject to the grant
 * ceiling, overrides never target owner memberships, no self-modification; every change bumps authz_version
 * and is audited with before/after.
 */
import { Injectable } from '@nestjs/common';
import {
  ORGANIZATION_SCOPE_TYPE,
  type PermissionDefinition,
  type PermissionOverride,
  type UpsertOverrideRequest,
} from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';

import { AuditService } from '../../audit-logs/application/audit.service.js';
import type { RequestTenant } from '../../auth/auth.types.js';
import { AccessPolicy } from '../../authorization/application/access-policy.service.js';
import { AuthorizationService } from '../../authorization/application/authorization.service.js';
import { AuthzChangeService } from '../../authorization/application/authz-change.service.js';
import { rbacErrors } from '../../authorization/domain/rbac-errors.js';
import {
  AuthorizationRepository,
  permissionGroup,
} from '../../authorization/infrastructure/authorization.repository.js';
import { toOverride } from '../../memberships/domain/member.mapper.js';
import { OverridesRepository } from '../infrastructure/overrides.repository.js';

@Injectable()
export class PermissionsService {
  constructor(
    private readonly catalogRows: AuthorizationRepository,
    private readonly overrides: OverridesRepository,
    private readonly policy: AccessPolicy,
    private readonly authz: AuthorizationService,
    private readonly changes: AuthzChangeService,
    private readonly audit: AuditService,
  ) {}

  async catalog(tenant: RequestTenant): Promise<PermissionDefinition[]> {
    const rows = await this.catalogRows.loadCatalog(tenant.organizationId);
    return rows
      .map((r) => ({
        key: r.key,
        description: r.description,
        group: permissionGroup(r),
        moduleKey: r.module?.key ?? null,
        scopableResourceTypes: r.scopableResourceTypes,
      }))
      .sort((a, b) => a.group.localeCompare(b.group) || a.key.localeCompare(b.key));
  }

  async list(tenant: RequestTenant, membershipId: string): Promise<PermissionOverride[]> {
    await this.policy.targetMembership(tenant, membershipId);
    return (await this.overrides.list(tenant, membershipId)).map(toOverride);
  }

  async upsert(actor: RequestTenant, membershipId: string, input: UpsertOverrideRequest): Promise<PermissionOverride> {
    const catalog = await this.authz.catalog(actor);
    const scopable = catalog.get(input.permissionKey);
    if (!scopable) throw rbacErrors.unknownPermission(input.permissionKey);
    const scope = input.scope ?? { type: ORGANIZATION_SCOPE_TYPE, id: actor.organizationId };
    if (scope.type === ORGANIZATION_SCOPE_TYPE ? scope.id !== actor.organizationId : !scopable.includes(scope.type))
      throw rbacErrors.invalidScope(scope.type);
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    if (expiresAt && expiresAt.getTime() <= Date.now())
      throw new AppException('VALIDATION_FAILED', 'Request validation failed.', {
        details: [{ field: 'expiresAt', code: 'too_small', message: 'must be in the future' }],
      });
    const effect = input.effect === 'deny' ? 'DENY' : 'ALLOW';

    const target = await this.policy.targetMembership(actor, membershipId);
    this.policy.assertNotSelf(actor, membershipId);
    if (target.isOwner) throw rbacErrors.ownerOverride();
    if (effect === 'ALLOW') await this.policy.assertCanGrant(actor, [input.permissionKey]);

    return this.changes.run(actor.organizationId, async ({ tx }) => {
      const current = await this.policy.targetMembership(actor, membershipId, tx);
      if (current.isOwner) throw rbacErrors.ownerOverride();
      const permissionId = await this.overrides.permissionId(input.permissionKey, tx);
      if (!permissionId) throw rbacErrors.unknownPermission(input.permissionKey);
      const before = await this.overrides.findByKey(
        actor,
        { membershipId, permissionKey: input.permissionKey, scopeType: scope.type, scopeId: scope.id },
        tx,
      );
      const after = await this.overrides.upsert(
        actor,
        {
          membershipId,
          permissionId,
          effect,
          scopeType: scope.type,
          scopeId: scope.id,
          reason: input.reason ?? null,
          expiresAt,
          createdById: actor.userId,
        },
        tx,
      );
      await this.audit.record(tx, {
        organizationId: actor.organizationId,
        actor: { type: 'USER', userId: actor.userId, membershipId: actor.membershipId },
        action: before ? 'membership.override_updated' : 'membership.override_created',
        resource: { type: 'membership', id: membershipId },
        metadata: { before: before ? toOverride(before) : null, after: toOverride(after) },
      });
      return toOverride(after);
    });
  }

  async remove(actor: RequestTenant, membershipId: string, overrideId: string): Promise<void> {
    await this.changes.run(actor.organizationId, async ({ tx }) => {
      await this.policy.targetMembership(actor, membershipId, tx);
      const before = await this.overrides.find(actor, membershipId, overrideId, tx);
      if (!before) throw new AppException('NOT_FOUND', 'Override not found.');
      this.policy.assertNotSelf(actor, membershipId);
      await this.overrides.delete(actor, overrideId, tx);
      await this.audit.record(tx, {
        organizationId: actor.organizationId,
        actor: { type: 'USER', userId: actor.userId, membershipId: actor.membershipId },
        action: 'membership.override_deleted',
        resource: { type: 'membership', id: membershipId },
        metadata: { before: toOverride(before) },
      });
    });
  }
}
