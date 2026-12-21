/**
 * InvoicesService (BILLING §7): draft creation from a plan price / subscription period, finalisation
 * (DRAFT → OPEN, gap-free number from `invoice_number_sequences` in the same transaction, then immutable),
 * void, and the org-scoped read model. Payments / renewal scans are later roadmap items and call these methods.
 * Every write emits outbox events + `audit.record_requested` in its own transaction.
 */
import { Injectable } from '@nestjs/common';
import {
  type AdminInvoiceSummaryView,
  type AdminInvoiceView,
  type AdminListInvoicesQuery,
  EVENT_TYPES,
  type InvoiceEvent,
  type InvoiceSummaryView,
  type InvoiceView,
  type ListInvoicesQuery,
} from '@nexuscore/contracts';
import { AppException, paginated, type PaginatedResult, writeOutboxEvent } from '@nexuscore/service-kit';

import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BillingTransactionHost } from '../../../domain/tokens.js';
import { type BillingActor, eventActorOf, requestAudit } from '../../shared/billing-actor.js';
import { BillingSettingsRepository } from '../../settings/infrastructure/billing-settings.repository.js';
import { addDays } from '../../subscriptions/domain/periods.js';
import { formatInvoiceNumber, invoiceSequenceId } from '../domain/invoice-number.js';
import { canFinalize, canVoid } from '../domain/invoice-state.js';
import { computeTotals, lineAmount } from '../domain/invoice-totals.js';
import { type InvoiceRecord, InvoicesRepository, type InvoiceRow } from '../infrastructure/invoices.repository.js';

export interface CreateDraftInput {
  organizationId: string;
  planPriceId: string;
  /** Subscription the invoice bills (its period is the default billing period). */
  subscriptionId?: string;
  periodStart?: Date;
  periodEnd?: Date;
  /** Billing intent applied when the invoice is paid (BILLING §5). */
  metadata?: Record<string, unknown>;
}

export interface DraftItemInput {
  type: 'SUBSCRIPTION' | 'PRORATION';
  description: string;
  /** Signed minor units (negative = credit, PRORATION only); quantity is always 1. */
  amountMinor: number;
  planPriceId: string;
  periodStart: Date;
  periodEnd: Date;
}

export interface CreateItemsDraftInput {
  organizationId: string;
  subscriptionId?: string;
  currency: string;
  items: DraftItemInput[];
  periodStart: Date;
  periodEnd: Date;
  metadata?: Record<string, unknown>;
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const num = (v: bigint): number => Number(v);

export const toInvoiceSummary = (i: InvoiceRow): InvoiceSummaryView => ({
  id: i.id,
  number: i.number,
  status: i.status.toLowerCase() as InvoiceSummaryView['status'],
  currency: i.currency,
  totalMinor: num(i.totalMinor),
  amountPaidMinor: num(i.amountPaidMinor),
  amountDueMinor: num(i.amountDueMinor),
  periodStart: iso(i.periodStart),
  periodEnd: iso(i.periodEnd),
  issuedAt: iso(i.issuedAt),
  dueAt: iso(i.dueAt),
  paidAt: iso(i.paidAt),
  createdAt: i.createdAt.toISOString(),
});

export const toInvoiceView = (i: InvoiceRecord): InvoiceView => ({
  ...toInvoiceSummary(i),
  subscriptionId: i.subscriptionId,
  subtotalMinor: num(i.subtotalMinor),
  discountMinor: num(i.discountMinor),
  taxRateBps: i.taxRateBps,
  taxMinor: num(i.taxMinor),
  voidedAt: iso(i.voidedAt),
  billingDetails: (i.billingDetails as Record<string, unknown> | null) ?? null,
  notes: i.notes,
  items: i.items.map((it) => ({
    id: it.id,
    type: it.type.toLowerCase() as InvoiceView['items'][number]['type'],
    description: it.description,
    quantity: it.quantity,
    unitAmountMinor: num(it.unitAmountMinor),
    amountMinor: num(it.amountMinor),
    planPriceId: it.planPriceId,
    periodStart: iso(it.periodStart),
    periodEnd: iso(it.periodEnd),
  })),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new AppException('NOT_FOUND', 'Invoice not found.');

@Injectable()
export class InvoicesService {
  constructor(
    private readonly tx: BillingTransactionHost,
    private readonly repo: InvoicesRepository,
    private readonly settings: BillingSettingsRepository,
  ) {}

  async list(organizationId: string, q: ListInvoicesQuery): Promise<PaginatedResult<InvoiceSummaryView>> {
    const { rows, total } = await this.repo.list(organizationId, {
      page: q.page,
      pageSize: q.pageSize,
      ...(q.status ? { status: q.status.toUpperCase() as InvoiceRow['status'] } : {}),
      ...(q.from ? { from: new Date(q.from) } : {}),
      ...(q.to ? { to: new Date(q.to) } : {}),
    });
    return paginated(rows.map(toInvoiceSummary), {
      type: 'page',
      page: q.page,
      pageSize: q.pageSize,
      totalItems: total,
      totalPages: Math.ceil(total / q.pageSize),
    });
  }

  async get(organizationId: string, invoiceId: string): Promise<InvoiceView> {
    if (!UUID.test(invoiceId)) throw notFound();
    const invoice = await this.repo.find(organizationId, invoiceId);
    if (!invoice) throw notFound();
    return toInvoiceView(invoice);
  }

  /** Creates a DRAFT with one SUBSCRIPTION line priced from `plan_prices` (never from the caller). */
  createDraft(input: CreateDraftInput, actor: BillingActor): Promise<InvoiceView> {
    return this.tx.run(async (tx) => {
      const price = await this.repo.priceWithPlan(tx, input.planPriceId);
      if (!price) throw new AppException('NOT_FOUND', 'Plan price not found.');
      const account = await this.repo.account(tx, input.organizationId);
      if (!account) throw new AppException('NOT_FOUND', 'Billing account not found.');
      let periodStart = input.periodStart ?? null;
      let periodEnd = input.periodEnd ?? null;
      if (input.subscriptionId) {
        const sub = await this.repo.subscription(tx, input.organizationId, input.subscriptionId);
        if (!sub) throw new AppException('NOT_FOUND', 'Subscription not found.');
        periodStart ??= sub.currentPeriodStart;
        periodEnd ??= sub.currentPeriodEnd;
      }
      if (periodStart && periodEnd && periodEnd <= periodStart) {
        throw new AppException('VALIDATION_FAILED', 'periodEnd must be after periodStart.');
      }
      const unit = Number(price.amountMinor);
      const amount = lineAmount(1, unit);
      const { taxRateBps } = await this.settings.read(tx);
      const totals = computeTotals([{ type: 'SUBSCRIPTION', amountMinor: amount }], {
        taxRateBps,
        taxExempt: account.taxExempt,
      });
      const invoice = await this.repo.create(
        tx,
        {
          organizationId: input.organizationId,
          subscriptionId: input.subscriptionId ?? null,
          status: 'DRAFT',
          currency: price.currency,
          ...totals,
          amountDueMinor: totals.totalMinor,
          periodStart,
          periodEnd,
          ...(input.metadata ? { metadata: input.metadata as never } : {}),
        },
        [
          {
            type: 'SUBSCRIPTION',
            description: `${price.plan.name} (${price.currency})`,
            quantity: 1,
            unitAmountMinor: unit,
            amountMinor: amount,
            planPriceId: price.id,
            periodStart,
            periodEnd,
          },
        ],
      );
      await requestAudit(tx, {
        organizationId: input.organizationId,
        actor,
        action: 'invoice.drafted',
        resourceType: 'invoice',
        resourceId: invoice.id,
        metadata: { totalMinor: totals.totalMinor, currency: price.currency },
      });
      return toInvoiceView(invoice);
    });
  }

  /** Creates a DRAFT from explicit lines (proration: negative PRORATION credit + charge); prices are computed server-side. */
  createDraftWithItems(input: CreateItemsDraftInput, actor: BillingActor): Promise<InvoiceView> {
    return this.tx.run(async (tx) => {
      const account = await this.repo.account(tx, input.organizationId);
      if (!account) throw new AppException('NOT_FOUND', 'Billing account not found.');
      if (input.items.length === 0) throw new AppException('BUSINESS_RULE_VIOLATION', 'Invoice has no items.');
      const { taxRateBps } = await this.settings.read(tx);
      const totals = computeTotals(
        input.items.map((i) => ({ type: i.type, amountMinor: i.amountMinor })),
        { taxRateBps, taxExempt: account.taxExempt },
      );
      const invoice = await this.repo.create(
        tx,
        {
          organizationId: input.organizationId,
          subscriptionId: input.subscriptionId ?? null,
          status: 'DRAFT',
          currency: input.currency,
          ...totals,
          amountDueMinor: totals.totalMinor,
          periodStart: input.periodStart,
          periodEnd: input.periodEnd,
          ...(input.metadata ? { metadata: input.metadata as never } : {}),
        },
        input.items.map((i) => ({
          type: i.type,
          description: i.description,
          quantity: 1,
          unitAmountMinor: i.amountMinor,
          amountMinor: i.amountMinor,
          planPriceId: i.planPriceId,
          periodStart: i.periodStart,
          periodEnd: i.periodEnd,
        })),
      );
      await requestAudit(tx, {
        organizationId: input.organizationId,
        actor,
        action: 'invoice.drafted',
        resourceType: 'invoice',
        resourceId: invoice.id,
        metadata: { totalMinor: totals.totalMinor, currency: input.currency },
      });
      return toInvoiceView(invoice);
    });
  }

  /** DRAFT → OPEN. Locks the invoice row, takes the next number, snapshots tax + billing details. */
  finalize(
    organizationId: string,
    invoiceId: string,
    actor: BillingActor,
    now = new Date(),
    opts: { dueAt?: Date } = {},
  ): Promise<InvoiceView> {
    return this.tx.run(async (tx) => {
      const invoice = await this.lockedInvoice(tx, organizationId, invoiceId);
      if (!canFinalize(invoice.status)) {
        throw new AppException(
          'INVALID_STATE_TRANSITION',
          `Invoice is ${invoice.status.toLowerCase()} and cannot be finalized.`,
          {
            meta: { from: invoice.status.toLowerCase(), to: 'open' },
          },
        );
      }
      if (invoice.items.length === 0) throw new AppException('BUSINESS_RULE_VIOLATION', 'Invoice has no items.');
      const account = await this.repo.account(tx, organizationId);
      const settings = await this.settings.read(tx);
      const totals = computeTotals(
        invoice.items.map((i) => ({ type: i.type, amountMinor: Number(i.amountMinor) })),
        { taxRateBps: settings.taxRateBps, taxExempt: account?.taxExempt ?? false },
      );
      const year = now.getUTCFullYear();
      const number = formatInvoiceNumber(year, await this.repo.nextSequenceValue(tx, invoiceSequenceId(year)));
      const dueAt = opts.dueAt ?? addDays(now, settings.paymentTermsDays);
      await this.repo.update(tx, organizationId, invoiceId, {
        status: 'OPEN',
        number,
        ...totals,
        amountDueMinor: totals.totalMinor - Number(invoice.amountPaidMinor),
        issuedAt: now,
        dueAt,
        billingDetails: {
          legalName: account?.legalName ?? account?.organizationName ?? null,
          email: account?.billingEmail ?? null,
          addressLine1: account?.addressLine1 ?? null,
          addressLine2: account?.addressLine2 ?? null,
          city: account?.city ?? null,
          region: account?.region ?? null,
          postalCode: account?.postalCode ?? null,
          country: account?.country ?? null,
          taxId: account?.taxId ?? null,
          taxExempt: account?.taxExempt ?? false,
        },
      });
      const after = (await this.repo.find(organizationId, invoiceId, tx))!;
      await writeOutboxEvent<InvoiceEvent['type'], InvoiceEvent['payload']>(tx, {
        source: 'billing-service',
        type: EVENT_TYPES.INVOICE_FINALIZED,
        aggregateType: 'invoice',
        aggregateId: invoiceId,
        organizationId,
        actor: eventActorOf(actor),
        payload: {
          invoiceId,
          number,
          totalMinor: Number(after.totalMinor),
          amountDueMinor: Number(after.amountDueMinor),
          currency: after.currency,
          dueAt: iso(after.dueAt),
        },
      });
      await requestAudit(tx, {
        organizationId,
        actor,
        action: 'invoice.finalized',
        resourceType: 'invoice',
        resourceId: invoiceId,
        metadata: { number, totalMinor: Number(after.totalMinor), currency: after.currency },
      });
      // `invoice.render-pdf` is triggered by the `invoice.finalized` outbox event (worker, events.billing).
      return toInvoiceView(after);
    });
  }

  /** OPEN (nothing paid) → VOID. */
  void(
    organizationId: string,
    invoiceId: string,
    actor: BillingActor,
    now = new Date(),
    reason?: string,
  ): Promise<InvoiceView> {
    return this.tx.run(async (tx) => {
      const invoice = await this.lockedInvoice(tx, organizationId, invoiceId);
      if (!canVoid(invoice.status, Number(invoice.amountPaidMinor))) {
        throw new AppException(
          'INVALID_STATE_TRANSITION',
          `Invoice is ${invoice.status.toLowerCase()} and cannot be voided.`,
          {
            meta: { from: invoice.status.toLowerCase(), to: 'void' },
          },
        );
      }
      await this.repo.update(tx, organizationId, invoiceId, { status: 'VOID', voidedAt: now });
      await requestAudit(tx, {
        organizationId,
        actor,
        action: 'invoice.voided',
        resourceType: 'invoice',
        resourceId: invoiceId,
        metadata: { number: invoice.number, ...(reason ? { reason } : {}) },
      });
      return toInvoiceView((await this.repo.find(organizationId, invoiceId, tx))!);
    });
  }

  /** Platform-admin: invoices across all organizations. */
  async adminList(q: AdminListInvoicesQuery): Promise<PaginatedResult<AdminInvoiceSummaryView>> {
    const { rows, total } = await this.repo.adminList({
      page: q.page,
      pageSize: q.pageSize,
      ...(q.status ? { status: q.status.toUpperCase() as InvoiceRow['status'] } : {}),
      ...(q.organizationId ? { organizationId: q.organizationId } : {}),
      ...(q.from ? { from: new Date(q.from) } : {}),
      ...(q.to ? { to: new Date(q.to) } : {}),
    });
    return paginated(
      rows.map((i) => ({ ...toInvoiceSummary(i), organizationId: i.organizationId })),
      {
        type: 'page',
        page: q.page,
        pageSize: q.pageSize,
        totalItems: total,
        totalPages: Math.ceil(total / q.pageSize),
      },
    );
  }

  async adminGet(invoiceId: string): Promise<AdminInvoiceView> {
    const organizationId = UUID.test(invoiceId) ? await this.repo.organizationIdOf(invoiceId) : null;
    if (!organizationId) throw notFound();
    return { ...(await this.get(organizationId, invoiceId)), organizationId };
  }

  /** Platform-admin void: resolves the owning organisation from the invoice id (404 when unknown). */
  async adminVoid(invoiceId: string, actor: BillingActor, reason?: string): Promise<InvoiceView> {
    const organizationId = UUID.test(invoiceId) ? await this.repo.organizationIdOf(invoiceId) : null;
    if (!organizationId) throw notFound();
    return this.void(organizationId, invoiceId, actor, new Date(), reason);
  }

  private async lockedInvoice(tx: BillingDbTransaction, organizationId: string, invoiceId: string) {
    if (!UUID.test(invoiceId) || !(await this.repo.lock(tx, organizationId, invoiceId))) throw notFound();
    const invoice = await this.repo.find(organizationId, invoiceId, tx);
    if (!invoice) throw notFound();
    return invoice;
  }
}
