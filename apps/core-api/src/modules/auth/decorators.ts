import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { PlatformRole } from '@nexuscore/db-core';
import { AppException } from '@nexuscore/service-kit';

import type { AppRequest, AuthPrincipal, RequestTenant } from './auth.types.js';

export const REQUIRE_VERIFIED_EMAIL_KEY = 'nexuscore:require-verified-email';
export const PLATFORM_ROLES_KEY = 'nexuscore:platform-roles';

/** 403 EMAIL_NOT_VERIFIED unless the session user's email is verified (org creation, invitation acceptance). */
export const RequireVerifiedEmail = (): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRE_VERIFIED_EMAIL_KEY, true);

/** Platform admin routes (`/api/v1/admin/*`): any of the listed platform roles (AUTHORIZATION §3.2). */
export const PlatformRoles = (...roles: PlatformRole[]): MethodDecorator & ClassDecorator =>
  SetMetadata(PLATFORM_ROLES_KEY, roles);

/** The authenticated principal (SessionGuard guarantees it on non-public routes). */
export const CurrentPrincipal = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthPrincipal => {
  const principal = ctx.switchToHttp().getRequest<AppRequest>().principal;
  if (!principal) throw new AppException('UNAUTHENTICATED', 'Authentication is required.');
  return principal;
});

/** The verified tenant context of an `/orgs/:orgId` route (TenantContextGuard). */
export const CurrentTenant = createParamDecorator((_data: unknown, ctx: ExecutionContext): RequestTenant => {
  const tenant = ctx.switchToHttp().getRequest<AppRequest>().tenant;
  if (!tenant) throw new AppException('INTERNAL_ERROR', 'Tenant context missing.');
  return tenant;
});

export const ALLOW_WITHOUT_TWO_FACTOR_KEY = 'nexuscore:allow-without-two-factor';

/**
 * Tenant route that stays reachable for a member WITHOUT 2FA when the organization requires it
 * (`security.require_2fa`), so an owner can always reach the settings to recover from a lock-out.
 */
export const AllowWithoutTwoFactor = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOW_WITHOUT_TWO_FACTOR_KEY, true);
