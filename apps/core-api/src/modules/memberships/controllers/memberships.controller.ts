import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { EffectivePermissions, Member, MemberDetail } from '@nexuscore/contracts';
import type { PaginatedResult } from '@nexuscore/service-kit';

import { ResourceIdPipe } from '../../../common/resource-id.pipe.js';
import type { RequestTenant } from '../../auth/auth.types.js';
import { CurrentTenant } from '../../auth/decorators.js';
import { MemberOnly, RequirePermissions } from '../../authorization/decorators.js';
import { MembershipsService } from '../application/memberships.service.js';
import { EmptyCommandDto, ListMembersQueryDto, SuspendMemberDto } from '../dto/membership.dto.js';

@ApiTags('members')
@ApiCookieAuth()
@Controller('orgs/:orgId')
export class MembershipsController {
  constructor(private readonly memberships: MembershipsService) {}

  @Get('members')
  @RequirePermissions('members.read')
  @ApiOperation({ summary: 'List members [page] (?q=&status=&roleId=&sort=)' })
  list(@CurrentTenant() tenant: RequestTenant, @Query() query: ListMembersQueryDto): Promise<PaginatedResult<Member>> {
    return this.memberships.list(tenant, query);
  }

  @Get('members/:membershipId')
  @RequirePermissions('members.read')
  @ApiOperation({ summary: 'Member detail incl. role assignments and overrides' })
  detail(
    @CurrentTenant() tenant: RequestTenant,
    @Param('membershipId', ResourceIdPipe) membershipId: string,
  ): Promise<MemberDetail> {
    return this.memberships.detail(tenant, membershipId);
  }

  @Get('members/:membershipId/effective-permissions')
  @RequirePermissions('roles.read')
  @ApiOperation({ summary: 'Explain a member’s effective permissions (grants, denies, sources)' })
  effective(
    @CurrentTenant() tenant: RequestTenant,
    @Param('membershipId', ResourceIdPipe) membershipId: string,
  ): Promise<EffectivePermissions> {
    return this.memberships.effectivePermissions(tenant, membershipId);
  }

  @Post('members/:membershipId/suspend')
  @HttpCode(200)
  @RequirePermissions('members.update')
  @ApiOperation({ summary: 'Suspend a member (access ends on the next request)' })
  suspend(
    @CurrentTenant() tenant: RequestTenant,
    @Param('membershipId', ResourceIdPipe) membershipId: string,
    @Body() body: SuspendMemberDto,
  ): Promise<Member> {
    return this.memberships.suspend(tenant, membershipId, body);
  }

  @Post('members/:membershipId/reactivate')
  @HttpCode(200)
  @RequirePermissions('members.update')
  @ApiOperation({ summary: 'Reactivate a suspended member' })
  reactivate(
    @CurrentTenant() tenant: RequestTenant,
    @Param('membershipId', ResourceIdPipe) membershipId: string,
    @Body() _body: EmptyCommandDto,
  ): Promise<Member> {
    return this.memberships.reactivate(tenant, membershipId);
  }

  @Delete('members/:membershipId')
  @HttpCode(204)
  @RequirePermissions('members.delete')
  @ApiOperation({ summary: 'Remove a member (status REMOVED; grants deleted; 422 for the last owner)' })
  async remove(
    @CurrentTenant() tenant: RequestTenant,
    @Param('membershipId', ResourceIdPipe) membershipId: string,
  ): Promise<void> {
    await this.memberships.remove(tenant, membershipId);
  }

  @Post('leave')
  @HttpCode(204)
  @MemberOnly()
  @ApiOperation({ summary: 'Leave the organization (not allowed for the last owner)' })
  async leave(@CurrentTenant() tenant: RequestTenant, @Body() _body: EmptyCommandDto): Promise<void> {
    await this.memberships.leave(tenant);
  }
}
