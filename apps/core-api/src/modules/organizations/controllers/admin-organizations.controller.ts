import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AdminOrganizationDetail, AdminOrganizationSummary } from '@nexuscore/contracts';
import type { PaginatedResult } from '@nexuscore/service-kit';

import type { AuthPrincipal } from '../../auth/auth.types.js';
import { CurrentPrincipal, PlatformRoles } from '../../auth/decorators.js';
import { AdminOrganizationsService } from '../application/admin-organizations.service.js';
import {
  AdminListOrganizationsQueryDto,
  AdminOrganizationIdParamDto,
  AdminReactivateOrganizationDto,
  AdminSuspendOrganizationDto,
} from '../dto/admin-organizations.dto.js';

/** Platform administration of organizations (API-CONTRACTS §6.16): support reads, admin suspends. Path param is `organizationId` (never `orgId`: not a tenant route). */
@ApiTags('admin')
@ApiCookieAuth()
@Controller('admin/organizations')
export class AdminOrganizationsController {
  constructor(private readonly organizations: AdminOrganizationsService) {}

  @Get()
  @PlatformRoles('PLATFORM_SUPPORT', 'PLATFORM_ADMIN')
  @ApiOperation({ summary: 'List/search organizations [page] (?q=&status=&sort=)' })
  list(@Query() q: AdminListOrganizationsQueryDto): Promise<PaginatedResult<AdminOrganizationSummary>> {
    return this.organizations.list(q);
  }

  @Get(':organizationId')
  @PlatformRoles('PLATFORM_SUPPORT', 'PLATFORM_ADMIN')
  @ApiOperation({ summary: 'Organization detail: status, member count, installed modules (no tenant business data)' })
  detail(@Param() params: AdminOrganizationIdParamDto): Promise<AdminOrganizationDetail> {
    return this.organizations.detail(params.organizationId);
  }

  @Post(':organizationId/suspend')
  @HttpCode(200)
  @PlatformRoles('PLATFORM_ADMIN')
  @ApiOperation({ summary: 'Suspend an organization (tenant routes answer 403 ORGANIZATION_SUSPENDED)' })
  suspend(
    @CurrentPrincipal() actor: AuthPrincipal,
    @Param() params: AdminOrganizationIdParamDto,
    @Body() body: AdminSuspendOrganizationDto,
  ): Promise<AdminOrganizationSummary> {
    return this.organizations.suspend(actor, params.organizationId, body.reason);
  }

  @Post(':organizationId/reactivate')
  @HttpCode(200)
  @PlatformRoles('PLATFORM_ADMIN')
  @ApiOperation({ summary: 'Reactivate a suspended organization' })
  reactivate(
    @CurrentPrincipal() actor: AuthPrincipal,
    @Param() params: AdminOrganizationIdParamDto,
    @Body() _body: AdminReactivateOrganizationDto,
  ): Promise<AdminOrganizationSummary> {
    return this.organizations.reactivate(actor, params.organizationId);
  }
}
