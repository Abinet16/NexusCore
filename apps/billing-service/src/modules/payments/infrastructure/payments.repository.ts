/** Data access of PaymentsService: `payments` (tenant scoped) and the invoice row it settles. */
import { Inject, Injectable } from '@nestjs/common';
import type { Invoice, Prisma } from '@nexuscore/db-billing';

import { createTenantClient } from '../../../database/tenant-client.js';
import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';

export type PaymentRow = Prisma.PaymentGetPayload<object>;
export type RefundRow = Prisma.RefundGetPayload<object>;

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

  async list(
    organizationId: string,
    q: { page: number; pageSize: number; status?: PaymentRow['status']; invoiceId?: string },
  ): Promise<{ rows: PaymentRow[]; total: number }> {
    const where: Prisma.PaymentWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.invoiceId ? { invoiceId: q.invoiceId } : {}),
    };
    const client = this.scoped(organizationId);
    const [rows, total] = await Promise.all([
      client.payment.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      client.payment.count({ where }),
    ]);
    return { rows, total };
  }

  async update(
    tx: BillingDbTransaction,
    organizationId: string,
    id: string,
    data: Prisma.PaymentUncheckedUpdateInput,
  ): Promise<void> {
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

  /** `FOR UPDATE SKIP LOCKED`: false when another worker holds the invoice (or it does not exist). */
  async lockInvoiceSkipLocked(tx: BillingDbTransaction, organizationId: string, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM invoices WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE SKIP LOCKED`;
    return rows.length > 0;
  }

  /** Worker-initiated attempts of an invoice (`invoice:<id>:attempt:<n>`), any status. */
  attemptsOf(
    tx: BillingDbTransaction,
    organizationId: string,
    keyPrefix: string,
  ): Promise<{ status: PaymentRow['status']; createdAt: Date }[]> {
    return this.scoped(organizationId, tx).payment.findMany({
      where: { idempotencyKey: { startsWith: keyPrefix } },
      select: { status: true, createdAt: true },
    });
  }

  /** Default ACTIVE saved method of the organization (any ACTIVE one when none is flagged default). */
  async savedMethod(tx: BillingDbTransaction, organizationId: string) {
    const methods = await this.scoped(organizationId, tx).paymentMethod.findMany({
      where: { status: 'ACTIVE' },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      take: 1,
    });
    return methods[0] ?? null;
  }

  providerCustomerId(
    tx: BillingDbTransaction,
    organizationId: string,
    provider: PaymentRow['provider'],
  ): Promise<{ providerCustomerId: string } | null> {
    return this.scoped(organizationId, tx).billingCustomer.findFirst({
      where: { provider },
      select: { providerCustomerId: true },
    });
  }

  /**
   * Reconciliation claim (BILLING §5.4): atomically stamps `last_verified_at = now()` on up to `limit` in-flight
   * payments that are older than `cutoff` and were not verified since (`FOR UPDATE SKIP LOCKED` → concurrent
   * workers get disjoint sets). `prev` allows the caller to hand the claim back after a provider error.
   */
  async claimStale(cutoff: Date, limit: number) {
    return this.db.$queryRaw<
      {
        id: string;
        organization_id: string;
        provider: PaymentRow['provider'];
        provider_reference: string | null;
        prev: Date | null;
      }[]
    >`
      WITH c AS (
        SELECT id, last_verified_at AS prev FROM payments
        WHERE status IN ('PENDING', 'REQUIRES_ACTION', 'PROCESSING')
          AND created_at <= ${cutoff}
          AND (last_verified_at IS NULL OR last_verified_at <= ${cutoff})
        ORDER BY created_at ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED)
      UPDATE payments p SET last_verified_at = now() FROM c WHERE p.id = c.id
      RETURNING p.id, p.organization_id, p.provider, p.provider_reference, c.prev`;
  }

  async releaseClaim(id: string, prev: Date | null): Promise<void> {
    await this.db.$executeRaw`UPDATE payments SET last_verified_at = ${prev}::timestamp WHERE id = ${id}::uuid`;
  }

  invoice(tx: BillingDbTransaction, organizationId: string, id: string): Promise<Invoice | null> {
    return this.scoped(organizationId, tx).invoice.findFirst({ where: { id } });
  }

  async updateInvoice(
    tx: BillingDbTransaction,
    organizationId: string,
    id: string,
    data: Prisma.InvoiceUncheckedUpdateInput,
  ): Promise<void> {
    await this.scoped(organizationId, tx).invoice.updateMany({ where: { id }, data });
  }

  billingEmail(
    tx: BillingDbTransaction,
    organizationId: string,
  ): Promise<{ billingEmail: string | null; legalName: string | null } | null> {
    return tx.billingAccount.findUnique({ where: { organizationId }, select: { billingEmail: true, legalName: true } });
  }

  /** Cross-tenant list for platform-admin routes only (platform role enforced by the PrincipalGuard). */
  async adminList(q: {
    page: number;
    pageSize: number;
    status?: PaymentRow['status'];
    organizationId?: string;
    invoiceId?: string;
    provider?: PaymentRow['provider'];
  }): Promise<{ rows: PaymentRow[]; total: number }> {
    const where: Prisma.PaymentWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.organizationId ? { organizationId: q.organizationId } : {}),
      ...(q.invoiceId ? { invoiceId: q.invoiceId } : {}),
      ...(q.provider ? { provider: q.provider } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.payment.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.db.payment.count({ where }),
    ]);
    return { rows, total };
  }

  adminFind(id: string): Promise<PaymentRow | null> {
    return this.db.payment.findUnique({ where: { id } });
  }

  /** Cross-tenant lookup of the owning organization (platform-admin routes only). */
  async organizationOf(id: string): Promise<string | null> {
    return (
      (await this.db.payment.findUnique({ where: { id }, select: { organizationId: true } }))?.organizationId ?? null
    );
  }

  createRefund(tx: BillingDbTransaction, data: Prisma.RefundUncheckedCreateInput): Promise<RefundRow> {
    return this.scoped(data.organizationId, tx).refund.create({ data });
  }

  refundByKey(tx: BillingDbTransaction, organizationId: string, idempotencyKey: string): Promise<RefundRow | null> {
    return this.scoped(organizationId, tx).refund.findFirst({ where: { idempotencyKey } });
  }

  findRefund(tx: BillingDbTransaction, organizationId: string, id: string): Promise<RefundRow | null> {
    return this.scoped(organizationId, tx).refund.findFirst({ where: { id } });
  }

  async updateRefund(
    tx: BillingDbTransaction,
    organizationId: string,
    id: string,
    data: Prisma.RefundUncheckedUpdateInput,
  ): Promise<void> {
    await this.scoped(organizationId, tx).refund.updateMany({ where: { id }, data });
  }

  /** Sum of refunds still in flight (they reserve part of the refundable amount). */
  async pendingRefundedMinor(tx: BillingDbTransaction, organizationId: string, paymentId: string): Promise<bigint> {
    const r = await this.scoped(organizationId, tx).refund.aggregate({
      where: { paymentId, status: 'PENDING' },
      _sum: { amountMinor: true },
    });
    return r._sum.amountMinor ?? 0n;
  }
}
