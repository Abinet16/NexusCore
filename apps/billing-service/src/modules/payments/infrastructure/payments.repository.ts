/** Data access of PaymentsService: `payments` (tenant scoped) and the invoice row it settles. */
import { Inject, Injectable } from '@nestjs/common';
import type { Invoice, Prisma } from '@nexuscore/db-billing';

import { createTenantClient } from '../../../database/tenant-client.js';
import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';

export type PaymentRow = Prisma.PaymentGetPayload<object>;

@Injectable()
export class PaymentsRepository {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  private scoped(organizationId: string, tx?: BillingDbTransaction) {
    return createTenantClient((tx ?? this.db) as unknown as BillingDbTransaction, organizationId);
  }

  create(tx: BillingDbTransaction, data: Prisma.PaymentUncheckedCreateInput): Promise<PaymentRow> {
    return this.scoped(data.organizationId, tx).payment.create({ data });
  }

  find(organizationId: string, id: string, tx?: BillingDbTransaction): Promise<PaymentRow | null> {
    return this.scoped(organizationId, tx).payment.findFirst({ where: { id } });
  }

  async update(tx: BillingDbTransaction, organizationId: string, id: string, data: Prisma.PaymentUncheckedUpdateInput): Promise<void> {
    await this.scoped(organizationId, tx).payment.updateMany({ where: { id }, data });
  }

  /** `SELECT … FOR UPDATE` on the payment row (serialises concurrent applyResult calls). */
  async lock(tx: BillingDbTransaction, organizationId: string, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM payments WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;
    return rows.length > 0;
  }

  async lockInvoice(tx: BillingDbTransaction, organizationId: string, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM invoices WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;
    return rows.length > 0;
  }

  invoice(tx: BillingDbTransaction, organizationId: string, id: string): Promise<Invoice | null> {
    return this.scoped(organizationId, tx).invoice.findFirst({ where: { id } });
  }

  async updateInvoice(tx: BillingDbTransaction, organizationId: string, id: string, data: Prisma.InvoiceUncheckedUpdateInput): Promise<void> {
    await this.scoped(organizationId, tx).invoice.updateMany({ where: { id }, data });
  }

  billingEmail(tx: BillingDbTransaction, organizationId: string): Promise<{ billingEmail: string | null; legalName: string | null } | null> {
    return tx.billingAccount.findUnique({ where: { organizationId }, select: { billingEmail: true, legalName: true } });
  }
}
