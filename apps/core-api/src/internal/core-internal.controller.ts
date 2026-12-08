import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import {
  type BillingContactsResponse,
  type InternalOrganizationSummary,
  type ResolvePrincipalResponse,
  resolvePrincipalRequestSchema,
  type UsageGaugesResponse,
} from '@nexuscore/contracts';
import { createZodDto, Public, RequireServiceScopes, ServiceTokenGuard } from '@nexuscore/service-kit';

import { OrganizationInternalService } from '../modules/organizations/application/organization-internal.service.js';

class ResolvePrincipalDto extends createZodDto(resolvePrincipalRequestSchema) {}

/**
 * core-api internal API (API-CONTRACTS §8) on the internal listener only (:4100). `@Public()` opts out of the
 * end-user SessionGuard; ServiceTokenGuard requires a valid service token with the listed scope
 * (INTERNAL_SCOPE_MATRIX). Path params are named `organizationId` (never `orgId`): these are not tenant
 * routes of an end user.
 */
@Public()
@ApiExcludeController()
@UseGuards(ServiceTokenGuard)
@Controller('internal/v1')
export class CoreInternalController {
  constructor(private readonly internal: OrganizationInternalService) {}

  @Post('authz/resolve')
  @HttpCode(200)
  @RequireServiceScopes('authz:resolve')
  resolve(@Body() body: ResolvePrincipalDto): Promise<ResolvePrincipalResponse> {
    return this.internal.resolvePrincipal(body);
  }

  @Get('organizations/:organizationId')
  @RequireServiceScopes('organizations:read')
  summary(@Param('organizationId') organizationId: string): Promise<InternalOrganizationSummary> {
    return this.internal.summary(organizationId);
  }

  @Get('organizations/:organizationId/usage-gauges')
  @RequireServiceScopes('organizations:read')
  usageGauges(@Param('organizationId') organizationId: string): Promise<UsageGaugesResponse> {
    return this.internal.usageGauges(organizationId);
  }

  @Get('organizations/:organizationId/billing-contacts')
  @RequireServiceScopes('organizations:read')
  billingContacts(@Param('organizationId') organizationId: string): Promise<BillingContactsResponse> {
    return this.internal.billingContacts(organizationId);
  }
}
