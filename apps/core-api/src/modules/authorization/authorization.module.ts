import { Global, Module } from '@nestjs/common';
import { TenantRouteCheckModule } from '@nexuscore/service-kit';

import { AccessPolicy } from './application/access-policy.service.js';
import { AuthorizationService } from './application/authorization.service.js';
import { AuthzChangeService } from './application/authz-change.service.js';
import { AuthzVersionPublisher } from './application/authz-version.publisher.js';
import { PermissionSetCache } from './application/permission-set.cache.js';
import { PermissionsGuard } from './guards/permissions.guard.js';
import { PlatformRoleGuard } from './guards/platform-role.guard.js';
import {
  AuthorizationRepository,
  AuthzVersionRepository,
  MembershipAccessRepository,
} from './infrastructure/authorization.repository.js';

/**
 * AuthorizationModule (P4-2/P4-3): compiled-set resolver with Redis cache keyed by `authz_version`,
 * `authz_version` bump unit of work, anti-escalation policy, PermissionsGuard / PlatformRoleGuard and the
 * boot-time tenant-route declaration check (TenantRouteCheckModule).
 */
@Global()
@Module({
  imports: [TenantRouteCheckModule],
  providers: [
    AuthorizationRepository,
    MembershipAccessRepository,
    AuthzVersionRepository,
    PermissionSetCache,
    AuthorizationService,
    AuthzVersionPublisher,
    AuthzChangeService,
    AccessPolicy,
    PermissionsGuard,
    PlatformRoleGuard,
  ],
  exports: [
    AuthorizationService,
    PermissionSetCache,
    AuthzVersionPublisher,
    AuthzChangeService,
    AccessPolicy,
    AuthorizationRepository,
    MembershipAccessRepository,
    PermissionsGuard,
    PlatformRoleGuard,
  ],
})
export class AuthorizationModule {}
