/** `POST /api/v1/orgs/:orgId/billing/invoices/:invoiceId/pay` [Idem] (API-CONTRACTS §6.11). */
import { Body, Controller, Headers, HttpCode, Param, Post, UseInterceptors } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { type CheckoutResponse, payInvoiceRequestSchema } from '@nexuscore/contracts';
import { createZodDto, RequirePermissions } from '@nexuscore/service-kit';

import { CurrentPrincipal, CurrentTenant } from '../../principal/platform-roles.decorator.js';
import type { BillingPrincipal, BillingTenant } from '../../principal/principal.types.js';
import { PaymentsService } from '../application/payments.service.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';

class PayInvoiceDto extends createZodDto(payInvoiceRequestSchema) {}

@ApiTags('billing')
@ApiCookieAuth()
@Controller('orgs/:orgId/billing/invoices/:invoiceId/pay')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post()
  @HttpCode(200)
  @RequirePermissions('billing.manage')
  @UseInterceptors(IdempotencyInterceptor)
  pay(
    @CurrentTenant() t: BillingTenant,
    @CurrentPrincipal() p: BillingPrincipal,
    @Param('invoiceId') invoiceId: string,
    @Body() body: PayInvoiceDto,
    @Headers('idempotency-key') idempotencyKey: string,
  ): Promise<CheckoutResponse> {
    return this.payments.pay(t.organizationId, invoiceId, body, {
      actor: { type: 'user', userId: p.userId },
      userEmail: p.email,
      idempotencyKey,
    });
  }
}
