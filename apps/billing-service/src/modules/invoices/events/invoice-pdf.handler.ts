/**
 * Job `invoice.render-pdf`: consumer of `invoice.finalized` on `events.billing`, run by the worker inside
 * `consumeOnce`. Loads the (immutable) finalised invoice, renders the PDF and stores it under a
 * deterministic key (`invoices/<org>/<invoiceId>.pdf`) — re-running overwrites the same object.
 * The schema has no pdf key column, so the key is derived, not recorded.
 */
import { EVENT_TYPES, type IntegrationEvent } from '@nexuscore/contracts';
import { z } from 'zod';

import { createTenantClient } from '../../../database/tenant-client.js';
import type { BillingEventHandler } from '../../../domain/billing-event-handler.js';
import { type InvoicePdfParty, renderInvoicePdf } from '../domain/invoice-pdf.js';
import { type InvoicePdfStore, invoicePdfKey } from '../infrastructure/invoice-pdf-store.js';

export const INVOICE_RENDER_PDF_JOB = 'invoice.render-pdf';

const payloadSchema = z.object({ invoiceId: z.uuid() });

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

type RenderableInvoice = {
  number: string | null;
  currency: string;
  billingDetails: unknown;
  issuedAt: Date | null;
  dueAt: Date | null;
  taxRateBps: number;
  subtotalMinor: bigint;
  discountMinor: bigint;
  taxMinor: bigint;
  totalMinor: bigint;
  amountPaidMinor: bigint;
  amountDueMinor: bigint;
  items: { description: string; quantity: number; unitAmountMinor: bigint; amountMinor: bigint }[];
};

/** Renders a finalised invoice (with items) to PDF bytes; shared by the worker job and the on-demand API path. */
export function renderInvoiceRecordPdf(
  invoice: RenderableInvoice,
  organizationId: string,
  seller: InvoicePdfParty = { name: 'NexusCore' },
): Buffer {
  const d = (invoice.billingDetails ?? {}) as Record<string, unknown>;
  const buyer: InvoicePdfParty = {
    name: str(d.legalName) ?? organizationId,
    lines: [
      str(d.addressLine1),
      str(d.addressLine2),
      [str(d.postalCode), str(d.city), str(d.region)].filter(Boolean).join(' '),
      str(d.country),
      str(d.email),
      str(d.taxId) ? `Tax ID: ${str(d.taxId)}` : null,
    ].filter((l): l is string => !!l),
  };
  return renderInvoicePdf({
    number: invoice.number ?? '',
    currency: invoice.currency,
    seller,
    buyer,
    issuedAt: invoice.issuedAt,
    dueAt: invoice.dueAt,
    items: invoice.items.map((i) => ({
      description: i.description,
      quantity: i.quantity,
      unitAmountMinor: Number(i.unitAmountMinor),
      amountMinor: Number(i.amountMinor),
    })),
    subtotalMinor: Number(invoice.subtotalMinor),
    discountMinor: Number(invoice.discountMinor),
    taxRateBps: invoice.taxRateBps,
    taxMinor: Number(invoice.taxMinor),
    totalMinor: Number(invoice.totalMinor),
    amountPaidMinor: Number(invoice.amountPaidMinor),
    amountDueMinor: Number(invoice.amountDueMinor),
  });
}

export function createInvoicePdfHandler(
  store: InvoicePdfStore,
  seller: InvoicePdfParty = { name: 'NexusCore' },
): BillingEventHandler {
  return {
    consumer: INVOICE_RENDER_PDF_JOB,
    eventTypes: [EVENT_TYPES.INVOICE_FINALIZED],
    async handle(event: IntegrationEvent, tx) {
      const { invoiceId } = payloadSchema.parse(event.payload);
      const organizationId = event.organizationId;
      if (!organizationId) throw new Error(`event ${event.id}: missing organizationId`);
      const invoice = await createTenantClient(tx, organizationId).invoice.findFirst({
        where: { id: invoiceId },
        include: { items: { orderBy: { createdAt: 'asc' } } },
      });
      if (!invoice?.number) return; // gone or not finalised: nothing to render
      const bytes = renderInvoiceRecordPdf(invoice, organizationId, seller);
      await store.put(invoicePdfKey(organizationId, invoiceId), bytes);
    },
  };
}
