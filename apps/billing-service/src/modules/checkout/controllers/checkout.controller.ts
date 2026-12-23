/**
 * `POST /api/v1/orgs/:orgId/billing/subscription/checkout` and `…/subscription/change-plan` [Idem]
 * (API-CONTRACTS §6.9). Needs `billing.manage`; billing stays reachable while the org is suspended (to pay).
 */
import { Body, Controller, Headers, HttpCode, Post, UseInterceptors } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  changePlanRequestSchema,
  type ChangePlanResponse,
  checkoutRequestSchema,
  type CheckoutSubscriptionResponse,
} from '@nexuscore/contracts';
import { AllowSuspendedOrg, createZodDto, RequirePermissions } from '@nexuscore/service-kit';

import { IdempotencyInterceptor } from '../../payments/controllers/idempotency.interceptor.js';
import { CurrentPrincipal, CurrentTenant } from '../../principal/platform-roles.decorator.js';
import type { BillingPrincipal, BillingTenant } from '../../principal/principal.types.js';
import { CheckoutService } from '../application/checkout.service.js';

class CheckoutDto extends createZodDto(checkoutRequestSchema) {}
class ChangePlanDto extends createZodDto(changePlanRequestSchema) {}

@ApiTags('billing')
@ApiCookieAuth()
@AllowSuspendedOrg()
@Controller('orgs/:orgId/billing/subscription')
export class CheckoutController {
  constructor(private readonly checkout: CheckoutService) {}

  @Post('checkout')
  @HttpCode(200)
  @RequirePermissions('billing.manage')
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({ summary: 'Start a paid subscription: invoice + hosted checkout (free plans activate directly)' })
  start(
    @CurrentTenant() t: BillingTenant,
    @CurrentPrincipal() p: BillingPrincipal,
    @Body() body: CheckoutDto,
    @Headers('idempotency-key') idempotencyKey: string,
  ): Promise<CheckoutSubscriptionResponse> {
    return this.checkout.checkout(t.organizationId, body, {
      actor: { type: 'user', userId: p.userId },
      userEmail: p.email,
      idempotencyKey,
    });
  }

  @Post('change-plan')
  @HttpCode(200)
  @RequirePermissions('billing.manage')
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({
    summary: 'Change plan: upgrade → proration invoice + checkout; downgrade → scheduled; free → immediate',
  })
  changePlan(
    @CurrentTenant() t: BillingTenant,
    @CurrentPrincipal() p: BillingPrincipal,
    @Body() body: ChangePlanDto,
    @Headers('idempotency-key') idempotencyKey: string,
  ): Promise<ChangePlanResponse> {
    return this.checkout.changePlan(t.organizationId, body, {
      actor: { type: 'user', userId: p.userId },
      userEmail: p.email,
      idempotencyKey,
    });
  }
}
