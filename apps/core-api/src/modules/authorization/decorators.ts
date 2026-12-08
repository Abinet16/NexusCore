import { SetMetadata } from '@nestjs/common';
import type { PermissionKey } from '@nexuscore/contracts';

export const REQUIRED_PERMISSIONS_KEY = 'nexuscore:required-permissions';
export const MEMBER_ONLY_KEY = 'nexuscore:member-only';
export const ALLOW_SUSPENDED_ORG_KEY = 'nexuscore:allow-suspended-org';

/** ALL listed permissions, org-wide (AUTHORIZATION §8). */
export const RequirePermissions = (...permissions: PermissionKey[]): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);

/** Explicit "any active member" for a tenant route (AUTHORIZATION §8). */
export const MemberOnly = (): MethodDecorator & ClassDecorator => SetMetadata(MEMBER_ONLY_KEY, true);

/** Tenant route stays available while the organization is SUSPENDED (MULTI-TENANCY §7). */
export const AllowSuspendedOrg = (): MethodDecorator & ClassDecorator => SetMetadata(ALLOW_SUSPENDED_ORG_KEY, true);
