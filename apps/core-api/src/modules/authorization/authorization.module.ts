import { Global, Module } from '@nestjs/common';

import { AuthorizationService } from './application/authorization.service.js';
import { AuthzVersionPublisher } from './application/authz-version.publisher.js';
import { PermissionsGuard } from './guards/permissions.guard.js';
import { PlatformRoleGuard } from './guards/platform-role.guard.js';
import { AuthorizationRepository } from './infrastructure/authorization.repository.js';

/** AuthorizationModule (interim P3 subset: org-wide decisions, decorators, guards; full resolver = P4-2). */
@Global()
@Module({
  providers: [
    AuthorizationRepository,
    AuthorizationService,
    AuthzVersionPublisher,
    PermissionsGuard,
    PlatformRoleGuard,
  ],
  exports: [AuthorizationService, AuthzVersionPublisher, PermissionsGuard, PlatformRoleGuard],
})
export class AuthorizationModule {}
