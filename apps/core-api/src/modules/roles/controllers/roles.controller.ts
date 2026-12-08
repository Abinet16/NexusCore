import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { MemberRoleAssignment, Role } from '@nexuscore/contracts';
import { type PaginatedResult, RequireFeature } from '@nexuscore/service-kit';

import { ResourceIdPipe } from '../../../common/resource-id.pipe.js';
import type { RequestTenant } from '../../auth/auth.types.js';
import { CurrentTenant } from '../../auth/decorators.js';
import { RequirePermissions } from '../../authorization/decorators.js';
import { RolesService } from '../application/roles.service.js';
import {
  AssignRoleDto,
  CreateRoleDto,
  DeleteRoleQueryDto,
  ListRolesQueryDto,
  SetRolePermissionsDto,
  UpdateRoleDto,
} from '../dto/role.dto.js';

@ApiTags('roles')
@ApiCookieAuth()
@Controller('orgs/:orgId/roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequirePermissions('roles.read')
  @ApiOperation({ summary: 'List system + custom roles [page] (?type=system|custom)' })
  list(@CurrentTenant() tenant: RequestTenant, @Query() query: ListRolesQueryDto): Promise<PaginatedResult<Role>> {
    return this.roles.list(tenant, query);
  }

  @Get(':roleId')
  @RequirePermissions('roles.read')
  get(@CurrentTenant() tenant: RequestTenant, @Param('roleId', ResourceIdPipe) roleId: string): Promise<Role> {
    return this.roles.get(tenant, roleId);
  }

  @Post()
  @HttpCode(201)
  @RequirePermissions('roles.manage')
  @RequireFeature('flag.custom_roles')
  @ApiOperation({ summary: 'Create a custom role (422 PRIVILEGE_ESCALATION beyond the caller’s permissions)' })
  create(@CurrentTenant() tenant: RequestTenant, @Body() body: CreateRoleDto): Promise<Role> {
    return this.roles.create(tenant, body);
  }

  @Patch(':roleId')
  @RequirePermissions('roles.manage')
  @RequireFeature('flag.custom_roles')
  @ApiOperation({ summary: 'Rename / describe a custom role (409 for system roles)' })
  update(
    @CurrentTenant() tenant: RequestTenant,
    @Param('roleId', ResourceIdPipe) roleId: string,
    @Body() body: UpdateRoleDto,
  ): Promise<Role> {
    return this.roles.update(tenant, roleId, body);
  }

  @Put(':roleId/permissions')
  @RequirePermissions('roles.manage')
  @RequireFeature('flag.custom_roles')
  @ApiOperation({ summary: 'Replace the permission set of a custom role' })
  setPermissions(
    @CurrentTenant() tenant: RequestTenant,
    @Param('roleId', ResourceIdPipe) roleId: string,
    @Body() body: SetRolePermissionsDto,
  ): Promise<Role> {
    return this.roles.setPermissions(tenant, roleId, body);
  }

  @Delete(':roleId')
  @HttpCode(204)
  @RequirePermissions('roles.manage')
  @ApiOperation({ summary: 'Delete a custom role (?reassignToRoleId= moves its assignments first)' })
  async delete(
    @CurrentTenant() tenant: RequestTenant,
    @Param('roleId', ResourceIdPipe) roleId: string,
    @Query() query: DeleteRoleQueryDto,
  ): Promise<void> {
    await this.roles.delete(tenant, roleId, query.reassignToRoleId);
  }
}

@ApiTags('roles')
@ApiCookieAuth()
@Controller('orgs/:orgId/members/:membershipId/roles')
export class MemberRolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequirePermissions('roles.read')
  list(
    @CurrentTenant() tenant: RequestTenant,
    @Param('membershipId', ResourceIdPipe) membershipId: string,
  ): Promise<MemberRoleAssignment[]> {
    return this.roles.listAssignments(tenant, membershipId);
  }

  @Post()
  @HttpCode(201)
  @RequirePermissions('roles.assign')
  @ApiOperation({ summary: 'Assign a role (optionally on a resource scope); owner role: owners only' })
  assign(
    @CurrentTenant() tenant: RequestTenant,
    @Param('membershipId', ResourceIdPipe) membershipId: string,
    @Body() body: AssignRoleDto,
  ): Promise<MemberRoleAssignment> {
    return this.roles.assign(tenant, membershipId, body);
  }

  @Delete(':assignmentId')
  @HttpCode(204)
  @RequirePermissions('roles.assign')
  @ApiOperation({ summary: 'Remove a role assignment (422 for the last owner)' })
  async unassign(
    @CurrentTenant() tenant: RequestTenant,
    @Param('membershipId', ResourceIdPipe) membershipId: string,
    @Param('assignmentId', ResourceIdPipe) assignmentId: string,
  ): Promise<void> {
    await this.roles.unassign(tenant, membershipId, assignmentId);
  }
}
