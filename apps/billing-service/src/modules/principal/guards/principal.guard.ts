/**
 * PrincipalGuard (AUTHORIZATION §10) — global, default-deny end-user guard of billing-service:
 *   `@Public()` routes skip it; otherwise a Better Auth session (validated by core-api) is required (401).
 *   On routes with `:orgId`: org unknown/deleted → 404, no ACTIVE membership → 403 NOT_A_MEMBER, SUSPENDED
 *   org → 403 unless `@AllowSuspendedOrg()`, then `@RequirePermissions` / `@RequireAnyPermission` evaluated
 *   by the shared pure evaluator over core's compiled set (explicit deny precedence, default deny);
 *   `@MemberOnly()` = any ACTIVE member; tenant routes without a declaration → 403 (and fail startup).
 */
import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PlatformRole, ResourceRef } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import {
  ALLOW_SUSPENDED_ORG_KEY,
  AppException,
  evaluatePermission,
  IS_PUBLIC_KEY,
  LOGGER,
  MEMBER_ONLY_KEY,
  type PermissionRequirement,
  REQUIRED_PERMISSIONS_KEY,
  RequestContext,
  TENANT_ROUTE_PARAM,
} from '@nexuscore/service-kit';

import { PrincipalService } from '../application/principal.service.js';
import { PrincipalAuditAdapter } from '../infrastructure/principal-audit.adapter.js';
import { PLATFORM_ROLES_KEY } from '../platform-roles.decorator.js';
import type { BillingRequest } from '../principal.types.js';

// case-insensitive: Express matches routes case-insensitively, so `/API/V1/Admin/...` is still an admin route
const ADMIN_PATH = /^\/api\/v1\/admin(\/|$)/i;

const denied = (permission?: string) =>
  new AppException('PERMISSION_DENIED', 'You do not have permission to perform this action.', {
    ...(permission ? { meta: { permission } } : {}),
  });

@Injectable()
export class PrincipalGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly principals: PrincipalService,
    private readonly audit: PrincipalAuditAdapter,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const req = context.switchToHttp().getRequest<BillingRequest>();
    const orgId = (req.params as Record<string, string | undefined> | undefined)?.[TENANT_ROUTE_PARAM];
    const isAdmin = ADMIN_PATH.test(req.path);
    const resolved = await this.principals.resolve(req.headers.cookie, isAdmin ? undefined : orgId);
    req.principal = {
      userId: resolved.user.id,
      email: resolved.user.email,
      name: resolved.user.name,
      emailVerified: resolved.user.emailVerified,
      platformRole: resolved.user.platformRole,
      sessionTokenHash: resolved.sessionTokenHash,
    };
    RequestContext.set('userId', resolved.user.id);
    const platformRoles = this.reflector.getAllAndOverride<PlatformRole[] | undefined>(PLATFORM_ROLES_KEY, targets);
    if (platformRoles?.length || ADMIN_PATH.test(req.path)) {
      // §10 step 6: platform routes never grant tenant access; the role comes from core's answer only
      if (!platformRoles?.length || !platformRoles.includes(resolved.user.platformRole))
        throw new AppException('PLATFORM_ROLE_REQUIRED', 'A platform role is required for this action.');
      // P11-4: platform roles must have 2FA (core's live answer; user:ver bump invalidates the cached principal)
      if (resolved.user.twoFactorEnabled !== true)
        throw new AppException(
          'TWO_FACTOR_REQUIRED',
          'Two-factor authentication must be enabled on your account to use platform administration.',
          { meta: { reason: 'platform_role' } },
        );
      return true;
    }
    if (orgId === undefined) return true; // user-level route

    const org = resolved.organization;
    if (!org) throw new AppException('ORGANIZATION_NOT_FOUND', 'Organization not found.');
    if (!org.membership || !org.permissions)
      throw new AppException('NOT_A_MEMBER', 'You are not a member of this organization.');
    if (org.status === 'suspended' && !this.reflector.getAllAndOverride<boolean>(ALLOW_SUSPENDED_ORG_KEY, targets))
      throw new AppException('ORGANIZATION_SUSPENDED', 'This organization is suspended.');
    if (org.status !== 'active' && org.status !== 'suspended')
      throw new AppException('ORGANIZATION_NOT_FOUND', 'Organization not found.');
    // P11-4: organizations with `security.require_2fa` (cached with the principal, ≤ 60 s staleness)
    if (org.requireTwoFactor === true && resolved.user.twoFactorEnabled !== true)
      throw new AppException(
        'TWO_FACTOR_REQUIRED',
        'This organization requires two-factor authentication. Enable it on your account to continue.',
        { meta: { reason: 'organization' } },
      );

    req.tenant = {
      organizationId: org.id,
      membershipId: org.membership.id,
      userId: resolved.user.id,
      authzVersion: org.authzVersion,
      organizationStatus: org.status,
      roleKeys: org.membership.roleKeys,
      isOwner: org.membership.isOwner,
      permissions: org.permissions,
    };
    RequestContext.set('organizationId', org.id);
    RequestContext.set('membershipId', org.membership.id);

    const requirement = this.reflector.getAllAndOverride<PermissionRequirement | undefined>(
      REQUIRED_PERMISSIONS_KEY,
      targets,
    );
    if (requirement?.permissions.length) {
      const resource = this.resourceOf(requirement, req);
      const allowed = (p: string) => evaluatePermission(org.permissions!, org.id, p, resource).allowed;
      const deniedPermission =
        requirement.mode === 'any'
          ? requirement.permissions.some(allowed)
            ? null
            : requirement.permissions[0]!
          : (requirement.permissions.find((p) => !allowed(p)) ?? null);
      if (deniedPermission === null) return true;
      if (deniedPermission === 'billing.manage') await this.reportDenial(req, org.id, deniedPermission);
      throw denied(deniedPermission);
    }
    if (this.reflector.getAllAndOverride<boolean>(MEMBER_ONLY_KEY, targets)) return true;
    throw denied();
  }

  private resourceOf(requirement: PermissionRequirement, req: BillingRequest): ResourceRef | undefined {
    if (!requirement.resource) return undefined;
    const id = (req.params as Record<string, string | undefined>)[requirement.resource.idParam];
    if (!id) throw new AppException('NOT_FOUND', 'The requested resource was not found.');
    return { type: requirement.resource.type, id };
  }

  private async reportDenial(req: BillingRequest, organizationId: string, permission: string) {
    try {
      await this.audit.denied({
        organizationId,
        userId: req.principal!.userId,
        permission,
        method: req.method,
        route: (req.route as { path?: string } | undefined)?.path ?? req.path,
      });
    } catch (error) {
      this.logger.error({ err: error, permission }, 'failed to report billing authorization denial');
    }
  }
}
