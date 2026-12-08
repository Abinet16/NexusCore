import { Module } from '@nestjs/common';

import { OrganizationInternalService } from './application/organization-internal.service.js';
import { OrganizationsService } from './application/organizations.service.js';
import { MyOrganizationsController, OrganizationsController } from './controllers/organizations.controller.js';
import { TenantContextGuard } from './guards/tenant-context.guard.js';
import { OrganizationInternalRepository } from './infrastructure/organization-internal.repository.js';
import { MembershipsRepository } from './infrastructure/memberships.repository.js';
import { OrganizationsRepository } from './infrastructure/organizations.repository.js';
import { SystemRolesRepository } from './infrastructure/roles.repository.js';

/** OrganizationsModule (P3-5, P4-7, P4-10): create/get/update/context, slug rules, TenantContextGuard, /me/organizations, internal org APIs. */
@Module({
  controllers: [OrganizationsController, MyOrganizationsController],
  providers: [
    OrganizationsService,
    OrganizationsRepository,
    MembershipsRepository,
    SystemRolesRepository,
    TenantContextGuard,
    OrganizationInternalService,
    OrganizationInternalRepository,
  ],
  exports: [TenantContextGuard, OrganizationsService, OrganizationInternalService],
})
export class OrganizationsModule {}
