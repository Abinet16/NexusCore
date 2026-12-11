/**
 * PaymentsService (BILLING §5): creates payment attempts for OPEN invoices (amount/currency always read from
 * the invoice) and applies provider results through the single idempotent `applyResult` path
 * (webhooks, return-page verification and reconciliation will all call it).
 * Provider I/O happens outside DB transactions; every state change emits outbox events + audit in its own tx.
 */
import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
  type CheckoutResponse,
  EVENT_TYPES,
  type InvoiceEvent,
  type PayInvoiceRequest,
  type PaymentEvent,
  type PaymentProviderKey,
  type PaymentResult,
} from '@nexuscore/contracts';
import { AppException, InjectConfig, writeOutboxEvent } from '@nexuscore/service-kit';

import type { BillingServiceConfig } from '../../../config/billing-service.config.js';
import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BillingTransactionHost } from '../../../domain/tokens.js';
import { type BillingActor, eventActorOf, requestAudit, SYSTEM_ACTOR } from '../../shared/billing-actor.js';
import { canTransitionPayment, type PaymentState, toPaymentState } from '../domain/payment-state.js';
import { PaymentProviderRegistry } from '../domain/provider-registry.js';
import { type PaymentRow, PaymentsRepository } from '../infrastructure/payments.repository.js';
import { PAYMENT_PROVIDER_REGISTRY } from '../payments.tokens.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHECKOUT_TTL_MS = 60 * 60 * 1000;
const lower = (s: string): PaymentProviderKey => s.toLowerCase() as PaymentProviderKey;

export interface PayContext {
  actor: BillingActor;
  /** Client `Idempotency-Key`; generated when absent (service-level callers). */
  idempotencyKey?: string;
  /** Fallback customer email when the billing profile has none. */
  userEmail: string;
}

export interface ApplyOutcome {
  payment: PaymentRow;
  /** false when the call was a no-op (already applied / stale / backwards transition). */
  changed: boolean;
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly tx: BillingTransactionHost,
    private readonly repo: PaymentsRepository,
    @Inject(PAYMENT_PROVIDER_REGISTRY) private readonly registry: PaymentProviderRegistry,
    @InjectConfig() private readonly config: BillingServiceConfig,
  ) {}

  /** Creates a PENDING attempt for an OPEN invoice and starts a provider checkout. */
  async pay(organizationId: string, invoiceId: string, req: PayInvoiceRequest, ctx: PayContext): Promise<CheckoutResponse> {
    const provider = req.provider ? this.registry.get(req.provider) : undefined;
    const invoiceNotFound = () => new AppException('NOT_FOUND', 'Invoice not found.');

    const prepared = await this.tx.run(async (tx) => {
      if (!UUID.test(invoiceId) || !(await this.repo.lockInvoice(tx, organizationId, invoiceId))) throw invoiceNotFound();
      const invoice = (await this.repo.invoice(tx, organizationId, invoiceId))!;
      if (invoice.status !== 'OPEN') {
        throw new AppException('INVALID_STATE_TRANSITION', `Invoice is ${invoice.status.toLowerCase()} and cannot be paid.`, {
          meta: { from: invoice.status.toLowerCase(), to: 'paid' },
        });
      }
      const due = Number(invoice.amountDueMinor);
      if (due <= 0) throw new AppException('BUSINESS_RULE_VIOLATION', 'Invoice has nothing due.');
      const chosen = req.provider ? provider : this.registry.forCurrency(invoice.currency);
      if (!chosen) {
        throw new AppException(
          'BUSINESS_RULE_VIOLATION',
          req.provider ? 'Payment provider is not available.' : `No payment provider supports ${invoice.currency}.`,
        );
      }
      if (!this.registry.supports(chosen.key, invoice.currency)) {
        throw new AppException('BUSINESS_RULE_VIOLATION', `${chosen.key} does not support ${invoice.currency}.`);
      }
      const expiresAt = new Date(Date.now() + CHECKOUT_TTL_MS);
      const payment = await this.repo.create(tx, {
        organizationId,
        invoiceId,
        subscriptionId: invoice.subscriptionId,
        provider: chosen.key.toUpperCase() as 'STRIPE',
        status: 'PENDING',
        amountMinor: BigInt(due),
        currency: invoice.currency,
        idempotencyKey: `${organizationId}:${ctx.idempotencyKey ?? randomUUID()}`,
        initiatedById: ctx.actor.type === 'system' ? null : ctx.actor.userId,
        expiresAt,
      });
      await requestAudit(tx, {
        organizationId,
        actor: ctx.actor,
        action: 'payment.initiated',
        resourceType: 'payment',
        resourceId: payment.id,
        metadata: { invoiceId, provider: chosen.key, amountMinor: due, currency: invoice.currency },
      });
      const account = await this.repo.billingEmail(tx, organizationId);
      return { payment, invoice, chosen, expiresAt, email: account?.billingEmail ?? ctx.userEmail, name: account?.legalName ?? undefined };
    });

    const { payment, invoice, chosen } = prepared;
    const appUrl = this.config.APP_URL.replace(/\/$/, '');
    try {
      const session = await chosen.createCheckoutSession({
        paymentId: payment.id,
        idempotencyKey: payment.idempotencyKey,
        organizationId,
        invoiceId,
        amount: { amountMinor: Number(payment.amountMinor), currency: payment.currency },
        description: `Invoice ${invoice.number ?? invoice.id}`,
        customer: { email: prepared.email, ...(prepared.name ? { name: prepared.name } : {}) },
        successUrl: req.successUrl ?? `${appUrl}/settings/billing?payment=${payment.id}`,
        cancelUrl: req.cancelUrl ?? `${appUrl}/settings/billing`,
        webhookUrl: `${appUrl}/api/v1/webhooks/${chosen.key}`,
        savePaymentMethod: false,
        expiresAt: prepared.expiresAt,
        metadata: { paymentId: payment.id, invoiceId, organizationId },
      });
      await this.tx.run((tx) =>
        this.repo.update(tx, organizationId, payment.id, {
          providerReference: session.providerReference,
          providerCheckoutId: session.providerCheckoutId ?? null,
          checkoutUrl: session.checkoutUrl,
          expiresAt: session.expiresAt,
        }),
      );
      return {
        paymentId: payment.id,
        invoiceId,
        checkoutUrl: session.checkoutUrl,
        expiresAt: session.expiresAt.toISOString(),
      };
    } catch (err) {
      await this.applyResult(organizationId, payment.id, undefined, SYSTEM_ACTOR, {
        status: 'FAILED',
        failureCode: 'provider_error',
        failureMessage: 'Checkout could not be created.',
      });
      throw new AppException('PAYMENT_PROVIDER_ERROR', 'The payment provider could not start the checkout.', { cause: err });
    }
  }

  /**
   * Single idempotent application of a provider-verified result. Locks the payment (then its invoice), moves
   * state forward only, validates the confirmed amount/currency, and on success marks the invoice paid in the
   * same transaction. Repeating the same result is a no-op.
   */
  applyResult(
    organizationId: string,
    paymentId: string,
    result: PaymentResult | undefined,
    actor: BillingActor = SYSTEM_ACTOR,
    forced?: { status: PaymentState; failureCode: string; failureMessage?: string },
  ): Promise<ApplyOutcome> {
    return this.tx.run(async (tx) => {
      if (!UUID.test(paymentId) || !(await this.repo.lock(tx, organizationId, paymentId))) {
        throw new AppException('NOT_FOUND', 'Payment not found.');
      }
      const payment = (await this.repo.find(organizationId, paymentId, tx))!;
      let target: PaymentState = forced ? forced.status : toPaymentState(result!.status);
      let failureCode = forced?.failureCode ?? result?.failureCode ?? null;
      let failureMessage = forced?.failureMessage ?? result?.failureMessage ?? null;
      if (target === 'SUCCEEDED' && result) {
        const ok = result.amount.amountMinor === Number(payment.amountMinor) && result.amount.currency === payment.currency;
        if (!ok) {
          target = 'FAILED';
          failureCode = 'amount_mismatch';
          failureMessage = 'Confirmed amount differs from the expected amount.';
          await requestAudit(tx, {
            organizationId,
            actor,
            action: 'payment.amount_mismatch',
            resourceType: 'payment',
            resourceId: paymentId,
            outcome: 'failure',
            metadata: { expected: Number(payment.amountMinor), received: result.amount.amountMinor },
          });
        }
      }
      const from = payment.status as PaymentState;
      if (!canTransitionPayment(from, target)) return { payment, changed: false };

      const now = new Date();
      await this.repo.update(tx, organizationId, paymentId, {
        status: target,
        ...(result ? { providerReference: payment.providerReference ?? result.providerReference, lastVerifiedAt: now } : {}),
        ...(target === 'SUCCEEDED' ? { paidAt: result?.paidAt ?? now, failureCode: null, failureMessage: null } : {}),
        ...(target === 'FAILED' || target === 'CANCELLED' || target === 'EXPIRED' ? { failureCode, failureMessage } : {}),
        ...(result ? { providerMetadata: result.raw as never } : {}),
      });
      const after = (await this.repo.find(organizationId, paymentId, tx))!;
      const base = {
        paymentId,
        invoiceId: payment.invoiceId,
        provider: lower(payment.provider),
        amountMinor: Number(payment.amountMinor),
        currency: payment.currency,
      };
      const eventType =
        target === 'SUCCEEDED' ? EVENT_TYPES.PAYMENT_SUCCEEDED : target === 'FAILED' ? EVENT_TYPES.PAYMENT_FAILED : null;
      if (eventType) {
        await writeOutboxEvent<PaymentEvent['type'], PaymentEvent['payload']>(tx, {
          source: 'billing-service',
          type: eventType,
          aggregateType: 'payment',
          aggregateId: paymentId,
          organizationId,
          actor: eventActorOf(actor),
          payload: { ...base, ...(target === 'FAILED' && failureCode ? { failureCode } : {}) },
        });
      }
      await requestAudit(tx, {
        organizationId,
        actor,
        action: `payment.${target.toLowerCase()}`,
        resourceType: 'payment',
        resourceId: paymentId,
        outcome: target === 'FAILED' ? 'failure' : 'success',
        metadata: { from: from.toLowerCase(), invoiceId: payment.invoiceId, ...(failureCode ? { failureCode } : {}) },
      });
      if (target === 'SUCCEEDED' && payment.invoiceId) await this.settleInvoice(tx, organizationId, after, actor, now);
      return { payment: after, changed: true };
    });
  }

  private async settleInvoice(tx: BillingDbTransaction, organizationId: string, payment: PaymentRow, actor: BillingActor, now: Date) {
    const invoiceId = payment.invoiceId!;
    await this.repo.lockInvoice(tx, organizationId, invoiceId);
    const invoice = await this.repo.invoice(tx, organizationId, invoiceId);
    if (!invoice || invoice.status !== 'OPEN') {
      await requestAudit(tx, {
        organizationId,
        actor,
        action: 'payment.invoice_not_open',
        resourceType: 'payment',
        resourceId: payment.id,
        metadata: { invoiceId, invoiceStatus: invoice?.status.toLowerCase() ?? 'missing' },
      });
      return;
    }
    const paid = Number(invoice.amountPaidMinor) + Number(payment.amountMinor);
    const due = Math.max(0, Number(invoice.totalMinor) - paid);
    const fully = due === 0;
    await this.repo.updateInvoice(tx, organizationId, invoiceId, {
      amountPaidMinor: BigInt(paid),
      amountDueMinor: BigInt(due),
      ...(fully ? { status: 'PAID', paidAt: payment.paidAt ?? now } : {}),
    });
    if (!fully) return;
    await writeOutboxEvent<InvoiceEvent['type'], InvoiceEvent['payload']>(tx, {
      source: 'billing-service',
      type: EVENT_TYPES.INVOICE_PAID,
      aggregateType: 'invoice',
      aggregateId: invoiceId,
      organizationId,
      actor: eventActorOf(actor),
      payload: {
        invoiceId,
        number: invoice.number,
        totalMinor: Number(invoice.totalMinor),
        amountDueMinor: 0,
        currency: invoice.currency,
        dueAt: invoice.dueAt ? invoice.dueAt.toISOString() : null,
      },
    });
    await requestAudit(tx, {
      organizationId,
      actor,
      action: 'invoice.paid',
      resourceType: 'invoice',
      resourceId: invoiceId,
      metadata: { number: invoice.number, paymentId: payment.id },
    });
  }
}
