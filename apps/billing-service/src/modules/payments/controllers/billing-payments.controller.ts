/** Org payments + saved payment methods (API-CONTRACTS §6.10) under `/api/v1/orgs/:orgId/billing`. */
import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Query, UseInterceptors } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import {
  listPaymentsQuerySchema,
  type PaymentMethodSetupResponse,
  type PaymentMethodView,
  type PaymentView,
  setupPaymentMethodRequestSchema,
} from '@nexuscore/contracts';
import { AllowSuspendedOrg, createZodDto, type PaginatedResult, RequirePermissions } from '@nexuscore/service-kit';

import { CurrentPrincipal, CurrentTenant } from '../../principal/platform-roles.decorator.js';
import type { BillingPrincipal, BillingTenant } from '../../principal/principal.types.js';
import { PaymentMethodsService } from '../application/payment-methods.service.js';
import { PaymentsQueryService } from '../application/payments-query.service.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';

class ListPaymentsQueryDto extends createZodDto(listPaymentsQuerySchema) {}
class SetupDto extends createZodDto(setupPaymentMethodRequestSchema) {}

@ApiTags('billing')
@ApiCookieAuth()
@AllowSuspendedOrg()
@Controller('orgs/:orgId/billing')
export class BillingPaymentsController {
  constructor(
    private readonly payments: PaymentsQueryService,
    private readonly methods: PaymentMethodsService,
  ) {}

  @Get('payments')
  @RequirePermissions('billing.read')
  list(@CurrentTenant() t: BillingTenant, @Query() q: ListPaymentsQueryDto): Promise<PaginatedResult<PaymentView>> {
    return this.payments.list(t.organizationId, q);
  }

  @Get('payments/:paymentId')
  @RequirePermissions('billing.read')
  detail(@CurrentTenant() t: BillingTenant, @Param('paymentId') paymentId: string): Promise<PaymentView> {
    return this.payments.get(t.organizationId, paymentId);
  }

  @Get('payment-methods')
  @RequirePermissions('billing.read')
  listMethods(@CurrentTenant() t: BillingTenant): Promise<PaymentMethodView[]> {
    return this.methods.list(t.organizationId);
  }

  @Post('payment-methods/setup')
  @HttpCode(200)
  @RequirePermissions('billing.manage')
  @UseInterceptors(IdempotencyInterceptor)
  setup(
    @CurrentTenant() t: BillingTenant,
    @CurrentPrincipal() p: BillingPrincipal,
    @Body() body: SetupDto,
    @Headers('idempotency-key') idempotencyKey: string,
  ): Promise<PaymentMethodSetupResponse> {
    return this.methods.setup(t.organizationId, body.provider, { userEmail: p.email, idempotencyKey });
  }

  @Post('payment-methods/:id/default')
  @HttpCode(200)
  @RequirePermissions('billing.manage')
  setDefault(@CurrentTenant() t: BillingTenant, @Param('id') id: string): Promise<PaymentMethodView> {
    return this.methods.setDefault(t.organizationId, id, { type: 'user', userId: t.userId });
  }

  @Delete('payment-methods/:id')
  @HttpCode(204)
  @RequirePermissions('billing.manage')
  async remove(@CurrentTenant() t: BillingTenant, @Param('id') id: string): Promise<void> {
    await this.methods.remove(t.organizationId, id, { type: 'user', userId: t.userId });
  }
}
