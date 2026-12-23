/** Invoice read routes (API-CONTRACTS §6.11) under `/api/v1/orgs/:orgId/billing/invoices`. `/pdf` streams the stored PDF. */
import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { type InvoiceSummaryView, type InvoiceView, listInvoicesQuerySchema } from '@nexuscore/contracts';
import {
  AllowSuspendedOrg,
  createZodDto,
  type PaginatedResult,
  RawResponse,
  RequirePermissions,
} from '@nexuscore/service-kit';
import type { Response } from 'express';

import { CurrentTenant } from '../../principal/platform-roles.decorator.js';
import type { BillingTenant } from '../../principal/principal.types.js';
import { InvoicePdfService } from '../application/invoice-pdf.service.js';
import { InvoicesService } from '../application/invoices.service.js';

class ListInvoicesQueryDto extends createZodDto(listInvoicesQuerySchema) {}

@ApiTags('billing')
@ApiCookieAuth()
@AllowSuspendedOrg()
@Controller('orgs/:orgId/billing/invoices')
export class InvoicesController {
  constructor(
    private readonly invoices: InvoicesService,
    private readonly pdfs: InvoicePdfService,
  ) {}

  @Get()
  @RequirePermissions('billing.read')
  list(
    @CurrentTenant() t: BillingTenant,
    @Query() q: ListInvoicesQueryDto,
  ): Promise<PaginatedResult<InvoiceSummaryView>> {
    return this.invoices.list(t.organizationId, q);
  }

  @Get(':invoiceId')
  @RequirePermissions('billing.read')
  detail(@CurrentTenant() t: BillingTenant, @Param('invoiceId') invoiceId: string): Promise<InvoiceView> {
    return this.invoices.get(t.organizationId, invoiceId);
  }

  /** Streams the PDF (rendered on demand when the worker has not produced it yet). */
  @Get(':invoiceId/pdf')
  @RawResponse()
  @RequirePermissions('billing.read')
  async pdf(
    @CurrentTenant() t: BillingTenant,
    @Param('invoiceId') invoiceId: string,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.pdfs.get(t.organizationId, invoiceId);
    res
      .status(200)
      .set({
        'Content-Type': 'application/pdf',
        'Content-Length': String(file.bytes.length),
        'Content-Disposition': `attachment; filename="${file.filename}"`,
        'Cache-Control': 'private, no-store',
      })
      .end(file.bytes);
  }
}
