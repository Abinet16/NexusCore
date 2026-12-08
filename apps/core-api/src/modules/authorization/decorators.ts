/**
 * Tenant-route authorization decorators (AUTHORIZATION §8). Defined once in `@nexuscore/service-kit` so
 * billing-service's PrincipalGuard reads the same metadata ("same algorithm, same decorators", §10).
 */
export {
  ALLOW_SUSPENDED_ORG_KEY,
  AllowSuspendedOrg,
  MEMBER_ONLY_KEY,
  MemberOnly,
  type PermissionRequirement,
  REQUIRED_PERMISSIONS_KEY,
  RequireAnyPermission,
  RequirePermissions,
} from '@nexuscore/service-kit';
