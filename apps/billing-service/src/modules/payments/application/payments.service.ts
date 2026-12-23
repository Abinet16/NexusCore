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
  type RefundView,
} from '@nexuscore/contracts';
import { AppException, InjectConfig, writeOutboxEvent } from '@nexuscore/service-kit';

import type { BillingServiceConfig } from '../../../config/billing-service.config.js';
import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BillingTransactionHost } from '../../../domain/tokens.js';
import { PaidInvoiceIntentService } from '../../checkout/application/paid-invoice-intent.service.js';
import { EntitlementsVersionPublisher } from '../../entitlements/infrastructure/entitlements-version.adapter.js';
import {
  actorUserIdOf,
  type BillingActor,
  eventActorOf,
  requestAudit,
  SYSTEM_ACTOR,
} from '../../shared/billing-actor.js';
import {
  attemptKey,
  attemptKeyPrefix,
  isAttemptDue,
  MAX_COLLECTION_ATTEMPTS,
} from '../../renewals/domain/renewal-schedule.js';
import { canTransitionPayment, isOpenPayment, type PaymentState, toPaymentState } from '../domain/payment-state.js';
import { PaymentProviderRegistry } from '../domain/provider-registry.js';
import { type PaymentRow, PaymentsRepository, type RefundRow } from '../infrastructure/payments.repository.js';
import { PAYMENT_PROVIDER_REGISTRY } from '../payments.tokens.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHECKOUT_TTL_MS = 60 * 60 * 1000;
/**
 * Open-redirect prevention (SECURITY §3.4): checkout return URLs are client-supplied, so only URLs on the web
 * app's own origin are honoured; anything else falls back to the default page.
 */
export function onAppOrigin(url: string | undefined, appUrl: string): string | undefined {
  if (!url) return undefined;
  try {
    const candidate = new URL(url);
    return candidate.origin === new URL(appUrl).origin && /^https?:$/.test(candidate.protocol)
      ? candidate.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

const lower = (s: string): PaymentProviderKey => s.toLowerCase() as PaymentProviderKey;

export interface PayContext {
  actor: BillingActor;
  /** Client `Idempotency-Key`; generated when absent (service-level callers). */
  idempotencyKey?: string;
  /** Fallback customer email when the billing profile has none. */
  userEmail: string;
}

const toRefundView = (r: RefundRow): RefundView => ({
  id: r.id,
  paymentId: r.paymentId,
  organizationId: r.organizationId,
  provider: lower(r.provider),
  amountMinor: Number(r.amountMinor),
  currency: r.currency,
  status: r.status.toLowerCase() as RefundView['status'],
  providerRefundId: r.providerRefundId,
  reason: r.reason,
  createdAt: r.createdAt.toISOString(),
});

/** Result of one worker collection attempt on an invoice (BILLING §7 `invoice.collect`). */
export type CollectOutcome =
  | { kind: 'skipped'; reason: 'locked' | 'not_open' | 'not_due' | 'in_flight' | 'exhausted' }
  /** No saved method / provider without off-session support: the invoice stays open (payment link + notification). */
  | { kind: 'no_method' }
  | { kind: 'charged'; paymentId: string; attempt: number; status: PaymentState }
  | { kind: 'failed'; paymentId: string; attempt: number; failureCode: string };

export interface ApplyOutcome {
  payment: PaymentRow;
  /** false when the call was a no-op (already applied / stale / backwards transition). */
  changed: boolean;
}

interface Applied extends ApplyOutcome {
  /** Entitlements version after a subscription change caused by the paid invoice (published post-commit). */
  entitlementsVersion?: number;
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly tx: BillingTransactionHost,
    private readonly repo: PaymentsRepository,
    @Inject(PAYMENT_PROVIDER_REGISTRY) private readonly registry: PaymentProviderRegistry,
    @InjectConfig() private readonly config: BillingServiceConfig,
    private readonly intents: PaidInvoiceIntentService,
    private readonly versions: EntitlementsVersionPublisher,
  ) {}

  /** Creates a PENDING attempt for an OPEN invoice and starts a provider checkout. */
  async pay(
    organizationId: string,
    invoiceId: string,
    req: PayInvoiceRequest,
    ctx: PayContext,
  ): Promise<CheckoutResponse> {
    const provider = req.provider ? this.registry.get(req.provider) : undefined;
    const invoiceNotFound = () => new AppException('NOT_FOUND', 'Invoice not found.');

    const prepared = await this.tx.run(async (tx) => {
      if (!UUID.test(invoiceId) || !(await this.repo.lockInvoice(tx, organizationId, invoiceId)))
        throw invoiceNotFound();
      const invoice = (await this.repo.invoice(tx, organizationId, invoiceId))!;
      if (invoice.status !== 'OPEN') {
        throw new AppException(
          'INVALID_STATE_TRANSITION',
          `Invoice is ${invoice.status.toLowerCase()} and cannot be paid.`,
          {
            meta: { from: invoice.status.toLowerCase(), to: 'paid' },
          },
        );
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
      return {
        payment,
        invoice,
        chosen,
        expiresAt,
        email: account?.billingEmail ?? ctx.userEmail,
        name: account?.legalName ?? undefined,
      };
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
        successUrl: onAppOrigin(req.successUrl, appUrl) ?? `${appUrl}/settings/billing?payment=${payment.id}`,
        cancelUrl: onAppOrigin(req.cancelUrl, appUrl) ?? `${appUrl}/settings/billing`,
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
      throw new AppException('PAYMENT_PROVIDER_ERROR', 'The payment provider could not start the checkout.', {
        cause: err,
      });
    }
  }

  /**
   * One off-session collection attempt (attempt `n` → idempotency key `invoice:<id>:attempt:<n>`, so two workers
   * can never create the same attempt). Skips unless the next attempt of the schedule is due; provider I/O happens
   * outside the transaction and the result goes through `applyResult` (success pays the invoice + rolls the period).
   */
  async attemptSavedCharge(organizationId: string, invoiceId: string, now = new Date()): Promise<CollectOutcome> {
    const prepared = await this.tx.run(
      async (
        tx,
      ): Promise<
        | CollectOutcome
        | {
            kind: 'go';
            payment: PaymentRow;
            provider: NonNullable<ReturnType<PaymentProviderRegistry['get']>>;
            methodId: string;
            customerId: string;
            attempt: number;
            method: string;
            description: string;
          }
      > => {
        if (!(await this.repo.lockInvoiceSkipLocked(tx, organizationId, invoiceId)))
          return { kind: 'skipped', reason: 'locked' };
        const invoice = (await this.repo.invoice(tx, organizationId, invoiceId))!;
        if (invoice.status !== 'OPEN' || Number(invoice.amountDueMinor) <= 0)
          return { kind: 'skipped', reason: 'not_open' };
        const attempts = await this.repo.attemptsOf(tx, organizationId, attemptKeyPrefix(invoiceId));
        if (attempts.some((a) => isOpenPayment(a.status as PaymentState)))
          return { kind: 'skipped', reason: 'in_flight' };
        if (attempts.length >= MAX_COLLECTION_ATTEMPTS) return { kind: 'skipped', reason: 'exhausted' };
        const issuedAt = invoice.issuedAt ?? invoice.createdAt;
        if (!isAttemptDue(attempts.length, issuedAt, invoice.dueAt ?? issuedAt, now))
          return { kind: 'skipped', reason: 'not_due' };
        const method = await this.repo.savedMethod(tx, organizationId);
        const provider = method ? this.registry.get(lower(method.provider)) : undefined;
        if (
          !method ||
          !provider?.chargeSavedPaymentMethod ||
          !provider.capabilities.savedPaymentMethods ||
          !this.registry.supports(provider.key, invoice.currency)
        ) {
          return { kind: 'no_method' };
        }
        const customer = await this.repo.providerCustomerId(tx, organizationId, method.provider);
        if (!customer) return { kind: 'no_method' };
        const attempt = attempts.length + 1;
        const payment = await this.repo.create(tx, {
          organizationId,
          invoiceId,
          subscriptionId: invoice.subscriptionId,
          paymentMethodId: method.id,
          provider: method.provider,
          status: 'PENDING',
          amountMinor: BigInt(Number(invoice.amountDueMinor)),
          currency: invoice.currency,
          idempotencyKey: attemptKey(invoiceId, attempt),
        });
        await requestAudit(tx, {
          organizationId,
          actor: SYSTEM_ACTOR,
          action: 'payment.initiated',
          resourceType: 'payment',
          resourceId: payment.id,
          metadata: {
            invoiceId,
            provider: provider.key,
            attempt,
            offSession: true,
            amountMinor: Number(payment.amountMinor),
            currency: payment.currency,
          },
        });
        return {
          kind: 'go',
          payment,
          provider,
          methodId: method.providerPaymentMethodId,
          customerId: customer.providerCustomerId,
          attempt,
          method: method.id,
          description: `Invoice ${invoice.number ?? invoice.id}`,
        };
      },
    );
    if (prepared.kind !== 'go') return prepared;

    const { payment, provider, attempt } = prepared;
    let result: PaymentResult;
    try {
      result = await provider.chargeSavedPaymentMethod!({
        paymentId: payment.id,
        idempotencyKey: payment.idempotencyKey,
        amount: { amountMinor: Number(payment.amountMinor), currency: payment.currency },
        description: prepared.description,
        providerCustomerId: prepared.customerId,
        providerPaymentMethodId: prepared.methodId,
        metadata: { paymentId: payment.id, invoiceId, organizationId },
      });
    } catch {
      const out = await this.applyResult(organizationId, payment.id, undefined, SYSTEM_ACTOR, {
        status: 'FAILED',
        failureCode: 'provider_error',
        failureMessage: 'The off-session charge could not be created.',
      });
      return {
        kind: 'failed',
        paymentId: payment.id,
        attempt,
        failureCode: out.payment.failureCode ?? 'provider_error',
      };
    }
    // keep the provider reference even when the charge is still pending, so reconciliation can look it up
    await this.tx.run((tx) =>
      this.repo.update(tx, organizationId, payment.id, { providerReference: result.providerReference }),
    );
    const out = await this.applyResult(organizationId, payment.id, result);
    const status = out.payment.status as PaymentState;
    return status === 'FAILED' || status === 'CANCELLED' || status === 'EXPIRED'
      ? { kind: 'failed', paymentId: payment.id, attempt, failureCode: out.payment.failureCode ?? 'declined' }
      : { kind: 'charged', paymentId: payment.id, attempt, status };
  }

  /**
   * Single idempotent application of a provider-verified result. Locks the payment (then its invoice), moves
   * state forward only, validates the confirmed amount/currency, and on success marks the invoice paid in the
   * same transaction. Repeating the same result is a no-op.
   */
  async applyResult(
    organizationId: string,
    paymentId: string,
    result: PaymentResult | undefined,
    actor: BillingActor = SYSTEM_ACTOR,
    forced?: { status: PaymentState; failureCode: string; failureMessage?: string },
  ): Promise<ApplyOutcome> {
    const { entitlementsVersion, ...outcome } = await this.applyResultInTx(
      organizationId,
      paymentId,
      result,
      actor,
      forced,
    );
    if (entitlementsVersion !== undefined) await this.versions.publish(organizationId, entitlementsVersion);
    return outcome;
  }

  private applyResultInTx(
    organizationId: string,
    paymentId: string,
    result: PaymentResult | undefined,
    actor: BillingActor,
    forced?: { status: PaymentState; failureCode: string; failureMessage?: string },
  ): Promise<Applied> {
    return this.tx.run(
      async (tx): Promise<Applied> => {
        if (!UUID.test(paymentId) || !(await this.repo.lock(tx, organizationId, paymentId))) {
          throw new AppException('NOT_FOUND', 'Payment not found.');
        }
        const payment = (await this.repo.find(organizationId, paymentId, tx))!;
        let target: PaymentState = forced ? forced.status : toPaymentState(result!.status);
        let failureCode = forced?.failureCode ?? result?.failureCode ?? null;
        let failureMessage = forced?.failureMessage ?? result?.failureMessage ?? null;
        if (target === 'SUCCEEDED' && result) {
          const ok =
            result.amount.amountMinor === Number(payment.amountMinor) && result.amount.currency === payment.currency;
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
          ...(result
            ? { providerReference: payment.providerReference ?? result.providerReference, lastVerifiedAt: now }
            : {}),
          ...(target === 'SUCCEEDED' ? { paidAt: result?.paidAt ?? now, failureCode: null, failureMessage: null } : {}),
          ...(target === 'FAILED' || target === 'CANCELLED' || target === 'EXPIRED'
            ? { failureCode, failureMessage }
            : {}),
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
          target === 'SUCCEEDED'
            ? EVENT_TYPES.PAYMENT_SUCCEEDED
            : target === 'FAILED'
              ? EVENT_TYPES.PAYMENT_FAILED
              : null;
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
        const entitlementsVersion =
          target === 'SUCCEEDED' && payment.invoiceId
            ? await this.settleInvoice(tx, organizationId, after, actor, now)
            : undefined;
        return { payment: after, changed: true, ...(entitlementsVersion !== undefined ? { entitlementsVersion } : {}) };
      },
      { timeout: 15_000 },
    );
  }

  /** Owning organization of a payment (platform-admin routes carry no org). */
  async organizationOf(paymentId: string): Promise<string> {
    const orgId = UUID.test(paymentId) ? await this.repo.organizationOf(paymentId) : null;
    if (!orgId) throw new AppException('NOT_FOUND', 'Payment not found.');
    return orgId;
  }

  /**
   * Refunds (part of) a SUCCEEDED / PARTIALLY_REFUNDED payment. Amount defaults to the remaining refundable
   * amount and may never exceed it (in-flight refunds reserve their share). A PENDING `refunds` row is written
   * first (idempotent on `refund:<org>:<key>`), the provider is called outside any transaction with the refund id
   * as its idempotency key, then the result is applied: payment totals/status, audit and `payment.refunded`.
   */
  async refund(
    organizationId: string,
    paymentId: string,
    amountMinor: number | undefined,
    reason: string,
    actor: BillingActor,
    idempotencyKey: string = randomUUID(),
  ): Promise<RefundView> {
    const key = `refund:${organizationId}:${idempotencyKey}`;
    const prepared = await this.tx.run(async (tx) => {
      if (!UUID.test(paymentId) || !(await this.repo.lock(tx, organizationId, paymentId)))
        throw new AppException('NOT_FOUND', 'Payment not found.');
      const existing = await this.repo.refundByKey(tx, organizationId, key);
      if (existing) {
        if (existing.paymentId !== paymentId)
          throw new AppException('IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was already used for another payment.');
        return { replay: existing, refund: undefined, payment: undefined, provider: undefined } as const;
      }
      const payment = (await this.repo.find(organizationId, paymentId, tx))!;
      if (payment.status !== 'SUCCEEDED' && payment.status !== 'PARTIALLY_REFUNDED') {
        throw new AppException(
          'INVALID_STATE_TRANSITION',
          `Payment is ${payment.status.toLowerCase()} and cannot be refunded.`,
          {
            meta: { from: payment.status.toLowerCase(), to: 'refunded' },
          },
        );
      }
      const provider = this.registry.get(lower(payment.provider));
      if (!provider?.capabilities.refunds || !payment.providerReference) {
        throw new AppException(
          'BUSINESS_RULE_VIOLATION',
          `${payment.provider.toLowerCase()} payments cannot be refunded through the API.`,
          {
            meta: { rule: 'refunds_not_supported' },
          },
        );
      }
      const reserved = await this.repo.pendingRefundedMinor(tx, organizationId, paymentId);
      const remaining = Number(payment.amountMinor - payment.amountRefundedMinor - reserved);
      const amount = amountMinor ?? remaining;
      if (amount <= 0 || amount > remaining) {
        throw new AppException(
          'BUSINESS_RULE_VIOLATION',
          `Refund amount must be between 1 and the remaining refundable amount (${remaining}).`,
          {
            meta: { rule: 'refund_exceeds_remaining', remainingMinor: remaining },
          },
        );
      }
      if (amount < remaining && !provider.capabilities.partialRefunds) {
        throw new AppException('BUSINESS_RULE_VIOLATION', 'This provider does not support partial refunds.', {
          meta: { rule: 'partial_refund_unsupported' },
        });
      }
      const refund = await this.repo.createRefund(tx, {
        paymentId,
        organizationId,
        provider: payment.provider,
        amountMinor: BigInt(amount),
        currency: payment.currency,
        status: 'PENDING',
        reason,
        idempotencyKey: key,
        requestedById: actorUserIdOf(actor),
      });
      return { replay: undefined, refund, payment, provider } as const;
    });
    if (prepared.replay) return toRefundView(prepared.replay);

    const { refund, payment, provider } = prepared;
    let outcome;
    try {
      outcome = await provider.refundPayment({
        paymentId,
        providerReference: payment.providerReference!,
        amount: { amountMinor: Number(refund.amountMinor), currency: payment.currency },
        reason,
        idempotencyKey: refund.id,
      });
    } catch (err) {
      await this.tx.run(async (tx) => {
        await this.repo.updateRefund(tx, organizationId, refund.id, { status: 'FAILED' });
        await requestAudit(tx, {
          organizationId,
          actor,
          action: 'payment.refund_failed',
          resourceType: 'payment',
          resourceId: paymentId,
          outcome: 'failure',
          metadata: { refundId: refund.id, amountMinor: Number(refund.amountMinor) },
        });
      });
      throw new AppException('PAYMENT_PROVIDER_ERROR', 'The payment provider could not process the refund.', {
        cause: err,
      });
    }

    return this.tx.run(async (tx) => {
      await this.repo.lock(tx, organizationId, paymentId);
      await this.repo.updateRefund(tx, organizationId, refund.id, {
        status: outcome.status.toUpperCase() as 'PENDING',
        providerRefundId: outcome.providerRefundId,
      });
      const amount = Number(refund.amountMinor);
      if (outcome.status === 'succeeded') {
        const current = (await this.repo.find(organizationId, paymentId, tx))!;
        const refunded = Number(current.amountRefundedMinor) + amount;
        const full = refunded >= Number(current.amountMinor);
        await this.repo.update(tx, organizationId, paymentId, {
          amountRefundedMinor: BigInt(refunded),
          status: full ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
        });
        await writeOutboxEvent<PaymentEvent['type'], PaymentEvent['payload']>(tx, {
          source: 'billing-service',
          type: EVENT_TYPES.PAYMENT_REFUNDED,
          aggregateType: 'payment',
          aggregateId: paymentId,
          organizationId,
          actor: eventActorOf(actor),
          payload: {
            paymentId,
            invoiceId: payment.invoiceId,
            provider: lower(payment.provider),
            amountMinor: Number(payment.amountMinor),
            currency: payment.currency,
            refundId: refund.id,
            refundedMinor: amount,
            amountRefundedMinor: refunded,
          },
        });
      }
      await requestAudit(tx, {
        organizationId,
        actor,
        action:
          outcome.status === 'failed'
            ? 'payment.refund_failed'
            : outcome.status === 'pending'
              ? 'payment.refund_requested'
              : 'payment.refunded',
        resourceType: 'payment',
        resourceId: paymentId,
        outcome: outcome.status === 'failed' ? 'failure' : 'success',
        metadata: { refundId: refund.id, amountMinor: amount, reason, status: outcome.status },
      });
      return toRefundView((await this.repo.findRefund(tx, organizationId, refund.id))!);
    });
  }

  /** Marks the invoice paid and applies its checkout intent; returns the new entitlements version if one changed. */
  private async settleInvoice(
    tx: BillingDbTransaction,
    organizationId: string,
    payment: PaymentRow,
    actor: BillingActor,
    now: Date,
  ): Promise<number | undefined> {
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
      return undefined;
    }
    const paid = Number(invoice.amountPaidMinor) + Number(payment.amountMinor);
    const due = Math.max(0, Number(invoice.totalMinor) - paid);
    const fully = due === 0;
    await this.repo.updateInvoice(tx, organizationId, invoiceId, {
      amountPaidMinor: BigInt(paid),
      amountDueMinor: BigInt(due),
      ...(fully ? { status: 'PAID', paidAt: payment.paidAt ?? now } : {}),
    });
    if (!fully) return undefined;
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
    return this.intents.apply(tx, organizationId, invoice, actor, now);
  }
}
