import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import type { AuthPrincipal, RequestTenant } from '../../auth/auth.types.js';
import { CurrentPrincipal, CurrentTenant, PlatformRoles } from '../../auth/decorators.js';
import { RequirePermissions } from '../../authorization/decorators.js';
import { type AdminModuleDetail, type CatalogModule, ModulesRegistryService, type SyncResult } from '../application/modules-registry.service.js';

/** API-CONTRACTS §6.15: org marketplace listing. */
@ApiTags('modules')
@ApiCookieAuth()
@Controller('orgs/:orgId/modules')
export class OrgModulesCatalogController {
  constructor(private readonly registry: ModulesRegistryService) {}

  @Get('catalog')
  @RequirePermissions('modules.read')
  @ApiOperation({ summary: 'Module marketplace: published modules with entitlement status and install blockers' })
  catalog(@CurrentTenant() tenant: RequestTenant): Promise<CatalogModule[]> {
    return this.registry.catalog(tenant);
  }
}

/** API-CONTRACTS §6.16: platform registry (support reads, admin syncs). */
@ApiTags('admin')
@ApiCookieAuth()
@Controller('admin/modules')
export class AdminModulesController {
  constructor(private readonly registry: ModulesRegistryService) {}

  @Get()
  @PlatformRoles('PLATFORM_SUPPORT', 'PLATFORM_ADMIN')
  @ApiOperation({ summary: 'Module registry' })
  list() {
    return this.registry.adminList();
  }

  @Post('sync')
  @HttpCode(200)
  @PlatformRoles('PLATFORM_ADMIN')
  @ApiOperation({ summary: 'Re-sync the registry from the bundled manifests' })
  sync(@CurrentPrincipal() principal: AuthPrincipal): Promise<SyncResult> {
    return this.registry.sync({ userId: principal.userId });
  }

  @Get(':moduleKey')
  @PlatformRoles('PLATFORM_SUPPORT', 'PLATFORM_ADMIN')
  @ApiOperation({ summary: 'Registry entry with versions and permissions' })
  detail(@Param('moduleKey') moduleKey: string): Promise<AdminModuleDetail> {
    return this.registry.adminDetail(moduleKey);
  }
}
