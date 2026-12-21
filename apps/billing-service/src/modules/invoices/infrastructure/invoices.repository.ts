/** Data access of InvoicesService (BILLING §7): `invoices`, `invoice_items`, `invoice_number_sequences`. */
import { Inject, Injectable } from '@nestjs/common';
import type { BillingAccount, Prisma, PlanPrice, Subscription } from '@nexuscore/db-billing';

import { createTenantClient } from '../../../database/tenant-client.js';
import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';

export const invoiceWithItems = { items: { orderBy: { createdAt: 'asc' } } } satisfies Prisma.InvoiceInclude;
export type InvoiceRecord = Prisma.InvoiceGetPayload<{ include: typeof invoiceWithItems }>;
export type PriceWithPlan = PlanPrice & { plan: { key: string; name: string } };
export type InvoiceRow = Prisma.InvoiceGetPayload<object>;

export interface NewInvoiceItem {
  type: 'SUBSCRIPTION' | 'PRORATION' | 'USAGE' | 'DISCOUNT' | 'ADJUSTMENT';
  description: string;
  quantity: number;
  unitAmountMinor: number;
  amountMinor: number;
  planPriceId?: string | null;
  periodStart?: Date | null;
  periodEnd?: Date | null;
}

@Injectable()
export class InvoicesRepository {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  private scoped(organizationId: string, tx?: BillingDbTransaction) {
    return createTenantClient((tx ?? this.db) as unknown as BillingDbTransaction, organizationId);
  }

  async list(
    organizationId: string,
    q: { page: number; pageSize: number; status?: InvoiceRow['status']; from?: Date; to?: Date },
  ): Promise<{ rows: InvoiceRow[]; total: number }> {
    const where: Prisma.InvoiceWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    };
    const client = this.scoped(organizationId);
    const [rows, total] = await Promise.all([
      client.invoice.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      client.invoice.count({ where }),
    ]);
    return { rows, total };
  }

  /** Cross-tenant list for platform-admin routes only (platform role enforced by the PrincipalGuard). */
  async adminList(q: {
    page: number;
    pageSize: number;
    status?: InvoiceRow['status'];
    organizationId?: string;
    from?: Date;
    to?: Date;
  }): Promise<{ rows: InvoiceRow[]; total: number }> {
    const where: Prisma.InvoiceWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.organizationId ? { organizationId: q.organizationId } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.invoice.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.db.invoice.count({ where }),
    ]);
    return { rows, total };
  }

  /** Cross-tenant lookup for platform-admin routes only. */
  async organizationIdOf(id: string): Promise<string | null> {
    return (
      (await this.db.invoice.findUnique({ where: { id }, select: { organizationId: true } }))?.organizationId ?? null
    );
  }

  find(organizationId: string, id: string, tx?: BillingDbTransaction): Promise<InvoiceRecord | null> {
    return this.scoped(organizationId, tx).invoice.findFirst({ where: { id }, include: invoiceWithItems });
  }

  /** `SELECT … FOR UPDATE` on the invoice row (serialises finalise / void of the same invoice). */
  async lock(tx: BillingDbTransaction, organizationId: string, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM invoices WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;
    return rows.length > 0;
  }

  async create(
    tx: BillingDbTransaction,
    data: Omit<Prisma.InvoiceUncheckedCreateInput, 'items'>,
    items: readonly NewInvoiceItem[],
  ): Promise<InvoiceRecord> {
    const organizationId = data.organizationId;
    const client = this.scoped(organizationId, tx);
    const invoice = await client.invoice.create({ data });
    await client.invoiceItem.createMany({
      data: items.map((i) => ({
        invoiceId: invoice.id,
        organizationId,
        type: i.type,
        description: i.description,
        quantity: i.quantity,
        unitAmountMinor: BigInt(i.unitAmountMinor),
        amountMinor: BigInt(i.amountMinor),
        planPriceId: i.planPriceId ?? null,
        periodStart: i.periodStart ?? null,
        periodEnd: i.periodEnd ?? null,
      })),
    });
    const full = await this.find(organizationId, invoice.id, tx);
    return full!;
  }

  async update(
    tx: BillingDbTransaction,
    organizationId: string,
    id: string,
    data: Prisma.InvoiceUncheckedUpdateInput,
  ): Promise<void> {
    await this.scoped(organizationId, tx).invoice.updateMany({ where: { id }, data });
  }

  /**
   * Atomic increment of the sequence row. The upsert takes the row lock until the surrounding transaction ends,
   * so concurrent finalisations queue up and a rollback releases the number (gap-free).
   */
  async nextSequenceValue(tx: BillingDbTransaction, sequenceId: string): Promise<number> {
    const rows = await tx.$queryRaw<{ last_value: number }[]>`
      INSERT INTO invoice_number_sequences (id, last_value, updated_at)
      VALUES (${sequenceId}, 1, now())
      ON CONFLICT (id) DO UPDATE
        SET last_value = invoice_number_sequences.last_value + 1, updated_at = now()
      RETURNING last_value`;
    return rows[0]!.last_value;
  }

  priceWithPlan(tx: BillingDbTransaction, planPriceId: string): Promise<PriceWithPlan | null> {
    return tx.planPrice.findUnique({
      where: { id: planPriceId },
      include: { plan: { select: { key: true, name: true } } },
    });
  }

  account(tx: BillingDbTransaction, organizationId: string): Promise<BillingAccount | null> {
    return tx.billingAccount.findUnique({ where: { organizationId } });
  }

  subscription(tx: BillingDbTransaction, organizationId: string, id: string): Promise<Subscription | null> {
    return this.scoped(organizationId, tx).subscription.findFirst({ where: { id } });
  }
}
