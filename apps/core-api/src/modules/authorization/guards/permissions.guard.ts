/**
 * PermissionsGuard (AUTHORIZATION §8): evaluates `@RequirePermissions` on tenant routes after
 * TenantContextGuard. Every `/orgs/:orgId` route must declare `@RequirePermissions` or `@MemberOnly`
 * (checked by the cross-tenant harness; boot-time check arrives with P4-3) — a tenant route with
 * neither is denied here (default deny).
 */
import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PermissionKey } from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';

import type { AppRequest } from '../../auth/auth.types.js';
import { AuthorizationService } from '../application/authorization.service.js';
import { MEMBER_ONLY_KEY, REQUIRED_PERMISSIONS_KEY } from '../decorators.js';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authz: AuthorizationService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<AppRequest>();
    if (!req.tenant) return true; // not a tenant route
    const targets = [context.getHandler(), context.getClass()];
    const required = this.reflector.getAllAndOverride<PermissionKey[] | undefined>(REQUIRED_PERMISSIONS_KEY, targets);
    if (required?.length) {
      await this.authz.assertAll(req.tenant, required);
      return true;
    }
    if (this.reflector.getAllAndOverride<boolean>(MEMBER_ONLY_KEY, targets)) return true;
    throw new AppException('PERMISSION_DENIED', 'You do not have permission to perform this action.');
  }
}
