/** Org payment read model (API-CONTRACTS §6.10): list + detail, tenant scoped. */
import { Injectable } from '@nestjs/common';
import type {
  AdminListPaymentsQuery,
  AdminPaymentView,
  ListPaymentsQuery,
  PaymentProviderKey,
  PaymentView,
} from '@nexuscore/contracts';
import { AppException, paginated, type PaginatedResult } from '@nexuscore/service-kit';

import { type PaymentRow, PaymentsRepository } from '../infrastructure/payments.repository.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

export const toPaymentView = (p: PaymentRow): PaymentView => ({
  id: p.id,
  invoiceId: p.invoiceId,
  subscriptionId: p.subscriptionId,
  paymentMethodId: p.paymentMethodId,
  provider: p.provider.toLowerCase() as PaymentProviderKey,
  status: p.status.toLowerCase() as PaymentView['status'],
  amountMinor: Number(p.amountMinor),
  amountRefundedMinor: Number(p.amountRefundedMinor),
  currency: p.currency,
  failureCode: p.failureCode,
  failureMessage: p.failureMessage,
  expiresAt: iso(p.expiresAt),
  paidAt: iso(p.paidAt),
  createdAt: p.createdAt.toISOString(),
});

@Injectable()
export class PaymentsQueryService {
  constructor(private readonly repo: PaymentsRepository) {}

  async list(organizationId: string, q: ListPaymentsQuery): Promise<PaginatedResult<PaymentView>> {
    const { rows, total } = await this.repo.list(organizationId, {
      page: q.page,
      pageSize: q.pageSize,
      ...(q.status ? { status: q.status.toUpperCase() as PaymentRow['status'] } : {}),
      ...(q.invoiceId ? { invoiceId: q.invoiceId } : {}),
    });
    return paginated(rows.map(toPaymentView), {
      type: 'page',
      page: q.page,
      pageSize: q.pageSize,
      totalItems: total,
      totalPages: Math.ceil(total / q.pageSize),
    });
  }

  async get(organizationId: string, id: string): Promise<PaymentView> {
    const payment = UUID.test(id) ? await this.repo.find(organizationId, id) : null;
    if (!payment) throw new AppException('NOT_FOUND', 'Payment not found.');
    return toPaymentView(payment);
  }

  /** Platform-admin: payments across all organizations. */
  async adminList(q: AdminListPaymentsQuery): Promise<PaginatedResult<AdminPaymentView>> {
    const { rows, total } = await this.repo.adminList({
      page: q.page,
      pageSize: q.pageSize,
      ...(q.status ? { status: q.status.toUpperCase() as PaymentRow['status'] } : {}),
      ...(q.organizationId ? { organizationId: q.organizationId } : {}),
      ...(q.invoiceId ? { invoiceId: q.invoiceId } : {}),
      ...(q.provider ? { provider: q.provider.toUpperCase() as PaymentRow['provider'] } : {}),
    });
    return paginated(
      rows.map((p) => ({ ...toPaymentView(p), organizationId: p.organizationId })),
      {
        type: 'page',
        page: q.page,
        pageSize: q.pageSize,
        totalItems: total,
        totalPages: Math.ceil(total / q.pageSize),
      },
    );
  }

  async adminGet(id: string): Promise<AdminPaymentView> {
    const payment = UUID.test(id) ? await this.repo.adminFind(id) : null;
    if (!payment) throw new AppException('NOT_FOUND', 'Payment not found.');
    return { ...toPaymentView(payment), organizationId: payment.organizationId };
  }
}
