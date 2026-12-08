import { Body, Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { MyOrganization, Organization, OrganizationContext } from '@nexuscore/contracts';

import type { AuthPrincipal, RequestTenant } from '../../auth/auth.types.js';
import { CurrentPrincipal, CurrentTenant, RequireVerifiedEmail } from '../../auth/decorators.js';
import { AllowSuspendedOrg, MemberOnly, RequirePermissions } from '../../authorization/decorators.js';
import { OrganizationsService } from '../application/organizations.service.js';
import { CreateOrganizationDto, UpdateOrganizationDto } from '../dto/organization.dto.js';

@ApiTags('organizations')
@ApiCookieAuth()
@Controller('orgs')
export class OrganizationsController {
  constructor(private readonly organizations: OrganizationsService) {}

  @Post()
  @HttpCode(201)
  @RequireVerifiedEmail()
  @ApiOperation({ summary: 'Create an organization; the caller becomes its owner' })
  create(@CurrentPrincipal() principal: AuthPrincipal, @Body() body: CreateOrganizationDto): Promise<Organization> {
    return this.organizations.create(principal, body);
  }

  @Get(':orgId')
  @RequirePermissions('organization.read')
  @ApiOperation({ summary: 'Get an organization (members with organization.read)' })
  get(@CurrentTenant() tenant: RequestTenant): Promise<Organization> {
    return this.organizations.get(tenant);
  }

  @Get(':orgId/context')
  @MemberOnly()
  @AllowSuspendedOrg()
  @ApiOperation({ summary: 'Workspace bootstrap: organization, membership, effective permissions (UI gating)' })
  context(@CurrentTenant() tenant: RequestTenant): Promise<OrganizationContext> {
    return this.organizations.context(tenant);
  }

  @Patch(':orgId')
  @RequirePermissions('organization.update')
  @ApiOperation({ summary: 'Update name, slug or logo' })
  update(
    @CurrentTenant() tenant: RequestTenant,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Body() body: UpdateOrganizationDto,
  ): Promise<Organization> {
    return this.organizations.update(tenant, principal, body);
  }
}

@ApiTags('me')
@ApiCookieAuth()
@Controller('me/organizations')
export class MyOrganizationsController {
  constructor(private readonly organizations: OrganizationsService) {}

  @Get()
  @ApiOperation({ summary: 'Organizations where the caller has an ACTIVE membership' })
  list(@CurrentPrincipal() principal: AuthPrincipal): Promise<MyOrganization[]> {
    return this.organizations.listMine(principal);
  }
}
