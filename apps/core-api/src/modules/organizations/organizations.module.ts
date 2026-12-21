import { Module } from '@nestjs/common';

import { AdminOrganizationsService } from './application/admin-organizations.service.js';
import { OrganizationInternalService } from './application/organization-internal.service.js';
import { OrganizationsService } from './application/organizations.service.js';
import { AdminOrganizationsController } from './controllers/admin-organizations.controller.js';
import { MyOrganizationsController, OrganizationsController } from './controllers/organizations.controller.js';
import { TenantContextGuard } from './guards/tenant-context.guard.js';
import { AdminOrganizationsRepository } from './infrastructure/admin-organizations.repository.js';
import { OrganizationInternalRepository } from './infrastructure/organization-internal.repository.js';
import { MembershipsRepository } from './infrastructure/memberships.repository.js';
import { OrganizationsRepository } from './infrastructure/organizations.repository.js';
import { SystemRolesRepository } from './infrastructure/roles.repository.js';

/** OrganizationsModule (P3-5, P4-7, P4-10): create/get/update/context, slug rules, TenantContextGuard, /me/organizations, internal org APIs. */
@Module({
  controllers: [OrganizationsController, MyOrganizationsController, AdminOrganizationsController],
  providers: [
    OrganizationsService,
    OrganizationsRepository,
    MembershipsRepository,
    SystemRolesRepository,
    TenantContextGuard,
    OrganizationInternalService,
    OrganizationInternalRepository,
    AdminOrganizationsService,
    AdminOrganizationsRepository,
  ],
  exports: [TenantContextGuard, OrganizationsService, OrganizationInternalService],
})
export class OrganizationsModule {}
