import { Body, Controller, Delete, Get, HttpCode, Param, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { PermissionDefinition, PermissionOverride } from '@nexuscore/contracts';

import { ResourceIdPipe } from '../../../common/resource-id.pipe.js';
import type { RequestTenant } from '../../auth/auth.types.js';
import { CurrentTenant } from '../../auth/decorators.js';
import { RequirePermissions } from '../../authorization/decorators.js';
import { PermissionsService } from '../application/permissions.service.js';
import { UpsertOverrideDto } from '../dto/override.dto.js';

@ApiTags('permissions')
@ApiCookieAuth()
@Controller('orgs/:orgId')
export class PermissionsController {
  constructor(private readonly permissions: PermissionsService) {}

  @Get('permissions')
  @RequirePermissions('roles.read')
  @ApiOperation({ summary: 'Permission catalog of the organization (core + active modules), grouped' })
  catalog(@CurrentTenant() tenant: RequestTenant): Promise<PermissionDefinition[]> {
    return this.permissions.catalog(tenant);
  }

  @Get('members/:membershipId/overrides')
  @RequirePermissions('roles.read')
  list(
    @CurrentTenant() tenant: RequestTenant,
    @Param('membershipId', ResourceIdPipe) membershipId: string,
  ): Promise<PermissionOverride[]> {
    return this.permissions.list(tenant, membershipId);
  }

  @Put('members/:membershipId/overrides')
  @RequirePermissions('roles.assign')
  @ApiOperation({ summary: 'Create/replace a direct ALLOW/DENY override (422 on owner memberships)' })
  upsert(
    @CurrentTenant() tenant: RequestTenant,
    @Param('membershipId', ResourceIdPipe) membershipId: string,
    @Body() body: UpsertOverrideDto,
  ): Promise<PermissionOverride> {
    return this.permissions.upsert(tenant, membershipId, body);
  }

  @Delete('members/:membershipId/overrides/:overrideId')
  @HttpCode(204)
  @RequirePermissions('roles.assign')
  async remove(
    @CurrentTenant() tenant: RequestTenant,
    @Param('membershipId', ResourceIdPipe) membershipId: string,
    @Param('overrideId', ResourceIdPipe) overrideId: string,
  ): Promise<void> {
    await this.permissions.remove(tenant, membershipId, overrideId);
  }
}
