/**
 * Invoice PDF download (API-CONTRACTS §6.11). The worker renders `invoice.finalized` PDFs into the local store
 * (`invoices/<org>/<invoiceId>.pdf`); when the file is not there yet it is rendered on demand with the same
 * writer and stored, so the download never waits on the queue. Tenant isolation: the invoice is looked up
 * through the tenant-scoped client, the storage key always embeds the caller's organization.
 */
import { Injectable } from '@nestjs/common';
import { AppException, InjectConfig } from '@nexuscore/service-kit';

import type { BillingServiceConfig } from '../../../config/billing-service.config.js';
import { renderInvoiceRecordPdf } from '../events/invoice-pdf.handler.js';
import { invoicePdfKey, LocalInvoicePdfStore } from '../infrastructure/invoice-pdf-store.js';
import { InvoicesRepository } from '../infrastructure/invoices.repository.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface InvoicePdfFile {
  bytes: Buffer;
  filename: string;
}

@Injectable()
export class InvoicePdfService {
  private readonly store: LocalInvoicePdfStore;

  constructor(
    private readonly repo: InvoicesRepository,
    @InjectConfig() config: BillingServiceConfig,
  ) {
    this.store = new LocalInvoicePdfStore(config.INVOICE_PDF_DIR);
  }

  async get(organizationId: string, invoiceId: string): Promise<InvoicePdfFile> {
    if (!UUID.test(invoiceId)) throw new AppException('NOT_FOUND', 'Invoice not found.');
    const invoice = await this.repo.find(organizationId, invoiceId);
    if (!invoice) throw new AppException('NOT_FOUND', 'Invoice not found.');
    if (invoice.status === 'DRAFT' || !invoice.number) {
      throw new AppException('INVALID_STATE_TRANSITION', 'A draft invoice has no PDF.', {
        meta: { from: 'draft', to: 'open' },
      });
    }
    const key = invoicePdfKey(organizationId, invoice.id);
    let bytes = await this.store.get(key);
    if (!bytes) {
      bytes = renderInvoiceRecordPdf(invoice, organizationId);
      await this.store.put(key, bytes);
    }
    return { bytes, filename: `${invoice.number.replace(/[^A-Za-z0-9._-]/g, '_')}.pdf` };
  }
}
