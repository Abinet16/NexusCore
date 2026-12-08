import { Global, Module } from '@nestjs/common';
import { TenantRouteCheckModule } from '@nexuscore/service-kit';

import { InternalModule } from '../../internal/internal.module.js';
import { PrincipalService } from './application/principal.service.js';
import { PrincipalGuard } from './guards/principal.guard.js';
import { PrincipalAuditAdapter } from './infrastructure/principal-audit.adapter.js';

/**
 * PrincipalModule (AUTHORIZATION §10; P4-10 groundwork for P5-0): principal resolution through core-api
 * with a version-keyed Redis cache, the global PrincipalGuard and the boot-time tenant-route check.
 */
@Global()
@Module({
  imports: [InternalModule, TenantRouteCheckModule],
  providers: [PrincipalService, PrincipalGuard, PrincipalAuditAdapter],
  exports: [PrincipalService, PrincipalGuard],
})
export class PrincipalModule {}
