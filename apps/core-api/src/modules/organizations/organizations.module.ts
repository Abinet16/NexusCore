import { Module } from '@nestjs/common';

import { OrganizationsService } from './application/organizations.service.js';
import { MyOrganizationsController, OrganizationsController } from './controllers/organizations.controller.js';
import { TenantContextGuard } from './guards/tenant-context.guard.js';
import { MembershipsRepository } from './infrastructure/memberships.repository.js';
import { OrganizationsRepository } from './infrastructure/organizations.repository.js';
import { SystemRolesRepository } from './infrastructure/roles.repository.js';

/** OrganizationsModule (P3-5): create/get/update, slug rules, TenantContextGuard, /me/organizations. */
@Module({
  controllers: [OrganizationsController, MyOrganizationsController],
  providers: [
    OrganizationsService,
    OrganizationsRepository,
    MembershipsRepository,
    SystemRolesRepository,
    TenantContextGuard,
  ],
  exports: [TenantContextGuard, OrganizationsService],
})
export class OrganizationsModule {}
