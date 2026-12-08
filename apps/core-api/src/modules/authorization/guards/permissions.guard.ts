/**
 * PermissionsGuard (AUTHORIZATION §8) — global, after TenantContextGuard. On tenant routes it evaluates
 * the route's requirement through AuthorizationService:
 *   @RequirePermissions(...)   ALL (optionally on a resource scope from a route param)
 *   @RequireAnyPermission(...) ANY
 *   @MemberOnly()              any ACTIVE member
 *   none of these              → 403 (default deny; startup already fails for such routes, see
 *                                TenantRouteCheckModule)
 * Denials of privileged permissions (§5: roles.*, organization.*, billing.manage, members.delete,
 * modules.install) are written to audit_logs with outcome DENIED.
 */
import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ResourceRef } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import { AppException, LOGGER } from '@nexuscore/service-kit';

import { TransactionHost } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import type { AppRequest, RequestTenant } from '../../auth/auth.types.js';
import { AuthorizationService } from '../application/authorization.service.js';
import { MEMBER_ONLY_KEY, type PermissionRequirement, REQUIRED_PERMISSIONS_KEY } from '../decorators.js';

const PRIVILEGED_EXACT = new Set(['billing.manage', 'members.delete', 'modules.install']);
export const isPrivilegedPermission = (key: string): boolean =>
  key.startsWith('roles.') || key.startsWith('organization.') || PRIVILEGED_EXACT.has(key);

const denied = (permission: string) =>
  new AppException('PERMISSION_DENIED', 'You do not have permission to perform this action.', {
    meta: { permission },
  });

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authz: AuthorizationService,
    private readonly transactions: TransactionHost,
    private readonly audit: AuditService,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<AppRequest>();
    if (!req.tenant) return true; // not a tenant route
    const targets = [context.getHandler(), context.getClass()];
    const requirement = this.reflector.getAllAndOverride<PermissionRequirement | undefined>(
      REQUIRED_PERMISSIONS_KEY,
      targets,
    );
    if (requirement?.permissions.length) {
      const resource = this.resourceOf(requirement, req);
      const deniedPermission =
        requirement.mode === 'any'
          ? (await this.anyAllowed(req.tenant, requirement.permissions, resource))
            ? null
            : requirement.permissions[0]!
          : await this.authz.firstDenied(req.tenant, requirement.permissions, resource);
      if (deniedPermission === null) return true;
      if (isPrivilegedPermission(deniedPermission)) await this.recordDenial(req, req.tenant, deniedPermission);
      throw denied(deniedPermission);
    }
    if (this.reflector.getAllAndOverride<boolean>(MEMBER_ONLY_KEY, targets)) return true;
    throw new AppException('PERMISSION_DENIED', 'You do not have permission to perform this action.');
  }

  private resourceOf(requirement: PermissionRequirement, req: AppRequest): ResourceRef | undefined {
    if (!requirement.resource) return undefined;
    const id = (req.params as Record<string, string | undefined>)[requirement.resource.idParam];
    if (!id) throw new AppException('NOT_FOUND', 'The requested resource was not found.');
    return { type: requirement.resource.type, id };
  }

  private async anyAllowed(tenant: RequestTenant, permissions: readonly string[], resource?: ResourceRef) {
    for (const permission of permissions) if ((await this.authz.can(tenant, permission, resource)).allowed) return true;
    return false;
  }

  private async recordDenial(req: AppRequest, tenant: RequestTenant, permission: string): Promise<void> {
    try {
      await this.transactions.run((tx) =>
        this.audit.record(tx, {
          organizationId: tenant.organizationId,
          actor: { type: 'USER', userId: tenant.userId, membershipId: tenant.membershipId },
          action: 'authorization.denied',
          outcome: 'DENIED',
          resource: { type: 'permission', id: permission },
          metadata: { permission, method: req.method, route: req.route?.path ?? null },
        }),
      );
    } catch (error) {
      this.logger.error({ err: error, permission }, 'failed to audit authorization denial');
    }
  }
}
