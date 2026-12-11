/** Invoice read routes (API-CONTRACTS §6.11) under `/api/v1/orgs/:orgId/billing/invoices`. pay / pdf arrive with P6 payments. */
import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { type InvoiceSummaryView, type InvoiceView, listInvoicesQuerySchema } from '@nexuscore/contracts';
import { AllowSuspendedOrg, createZodDto, type PaginatedResult, RequirePermissions } from '@nexuscore/service-kit';

import { CurrentTenant } from '../../principal/platform-roles.decorator.js';
import type { BillingTenant } from '../../principal/principal.types.js';
import { InvoicesService } from '../application/invoices.service.js';

class ListInvoicesQueryDto extends createZodDto(listInvoicesQuerySchema) {}

@ApiTags('billing')
@ApiCookieAuth()
@AllowSuspendedOrg()
@Controller('orgs/:orgId/billing/invoices')
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  @RequirePermissions('billing.read')
  list(@CurrentTenant() t: BillingTenant, @Query() q: ListInvoicesQueryDto): Promise<PaginatedResult<InvoiceSummaryView>> {
    return this.invoices.list(t.organizationId, q);
  }

  @Get(':invoiceId')
  @RequirePermissions('billing.read')
  detail(@CurrentTenant() t: BillingTenant, @Param('invoiceId') invoiceId: string): Promise<InvoiceView> {
    return this.invoices.get(t.organizationId, invoiceId);
  }
}
