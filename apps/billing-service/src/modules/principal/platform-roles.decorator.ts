/**
 * Platform-admin billing routes (`/api/v1/admin/billing/*`, AUTHORIZATION §10 step 6): the principal is
 * resolved without an organization and its platform role must be one of the listed ones; an admin route
 * without the decorator is denied (default deny, 403 PLATFORM_ROLE_REQUIRED).
 */
import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { PlatformRole } from '@nexuscore/contracts';

import type { BillingPrincipal, BillingRequest, BillingTenant } from './principal.types.js';

export const PLATFORM_ROLES_KEY = 'nexuscore:billing-platform-roles';

export const PlatformRoles = (...roles: [PlatformRole, ...PlatformRole[]]): MethodDecorator & ClassDecorator =>
  SetMetadata(PLATFORM_ROLES_KEY, roles);

export const CurrentPrincipal = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): BillingPrincipal => ctx.switchToHttp().getRequest<BillingRequest>().principal!,
);

export const CurrentTenant = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): BillingTenant => ctx.switchToHttp().getRequest<BillingRequest>().tenant!,
);
