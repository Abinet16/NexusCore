/**
 * PlatformRoleGuard (AUTHORIZATION §3.2, SECURITY §3.8): `/api/v1/admin/*` routes require one of the
 * roles listed by `@PlatformRoles(...)`; an admin route without the decorator is denied (default deny).
 * Platform roles never grant tenant access. Platform roles also REQUIRE 2FA (P11-4): without a verified
 * TOTP secret the answer is 403 TWO_FACTOR_REQUIRED (meta.reason = platform_role) — the web shows the
 * enrollment prompt; enrollment itself lives on `/api/auth/two-factor/*` and `/me`, outside the admin area.
 */
import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PlatformRole } from '@nexuscore/db-core';
import { AppException } from '@nexuscore/service-kit';

import { TwoFactorPolicyService } from '../../auth/application/two-factor-policy.service.js';
import type { AppRequest } from '../../auth/auth.types.js';
import { PLATFORM_ROLES_KEY } from '../../auth/decorators.js';

// case-insensitive: Express matches routes case-insensitively, so `/API/V1/Admin/...` is still an admin route
const ADMIN_PATH = /^\/api\/v1\/admin(\/|$)/i;

@Injectable()
export class PlatformRoleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly twoFactor: TwoFactorPolicyService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<AppRequest>();
    const roles = this.reflector.getAllAndOverride<PlatformRole[] | undefined>(PLATFORM_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const isAdminPath = ADMIN_PATH.test(req.path);
    if (!roles?.length && !isAdminPath) return true;
    if (!req.principal || !roles?.length || !roles.includes(req.principal.platformRole))
      throw new AppException('PLATFORM_ROLE_REQUIRED', 'A platform role is required for this action.');
    await this.twoFactor.assertPlatformRoleCompliant(req.principal.userId);
    return true;
  }
}
