/** `GET|PUT /api/v1/orgs/:orgId/billing/profile` (API-CONTRACTS §6.9). */
import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { type BillingProfileView, billingProfileInputSchema } from '@nexuscore/contracts';
import { AllowSuspendedOrg, createZodDto, RequirePermissions } from '@nexuscore/service-kit';

import { CurrentTenant } from '../../principal/platform-roles.decorator.js';
import type { BillingTenant } from '../../principal/principal.types.js';
import { BillingProfileService } from '../application/billing-profile.service.js';

class BillingProfileDto extends createZodDto(billingProfileInputSchema) {}

@ApiTags('billing')
@ApiCookieAuth()
@AllowSuspendedOrg()
@Controller('orgs/:orgId/billing/profile')
export class BillingProfileController {
  constructor(private readonly profile: BillingProfileService) {}

  @Get()
  @RequirePermissions('billing.read')
  get(@CurrentTenant() t: BillingTenant): Promise<BillingProfileView> {
    return this.profile.get(t.organizationId);
  }

  @Put()
  @RequirePermissions('billing.manage')
  update(@CurrentTenant() t: BillingTenant, @Body() body: BillingProfileDto): Promise<BillingProfileView> {
    return this.profile.update(t.organizationId, body, { type: 'user', userId: t.userId });
  }
}
