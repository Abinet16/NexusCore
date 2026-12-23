/**
 * CheckoutService (BILLING §5.1, §7) — the flows that need money:
 *
 *   new paid subscription  free / trial / none → paid plan: draft invoice (intent `new_subscription`) → finalise →
 *                          PaymentsService.pay → checkout. The subscription switches when the payment succeeds
 *                          (PaidInvoiceIntentService, same transaction as `invoice.paid`).
 *   upgrade mid-period     proration invoice: negative PRORATION line (unused time of the old price) + positive
 *                          PRORATION line (remaining time of the new price), intent `upgrade`. Same rules as above.
 *   downgrade / free       no invoice: delegated to SubscriptionsService (scheduled at period end / immediate).
 *
 * Plans never switch before the payment is confirmed; a failed provider start voids the invoice it created.
 */
import { Injectable } from '@nestjs/common';
import {
  BILLING_RULES,
  type ChangePlanRequest,
  type ChangePlanResponse,
  type CheckoutResponse,
  type CheckoutSubscriptionResponse,
  type InvoiceView,
} from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';

import { BillingTransactionHost } from '../../../domain/tokens.js';
import { InvoicesService } from '../../invoices/application/invoices.service.js';
import { type PayContext, PaymentsService } from '../../payments/application/payments.service.js';
import { requestAudit } from '../../shared/billing-actor.js';
import { toStatus } from '../../shared/billing-mappers.js';
import { SubscriptionsService } from '../../subscriptions/application/subscriptions.service.js';
import { toSubscriptionView } from '../../subscriptions/application/subscription-view.js';
import { addInterval } from '../../subscriptions/domain/periods.js';
import { pricePerDay, prorate } from '../../subscriptions/domain/proration.js';
import {
  type PriceWithPlan,
  SubscriptionsRepository,
} from '../../subscriptions/infrastructure/subscriptions.repository.js';
import type { CheckoutIntent } from '../domain/checkout-intent.js';

const rule = (r: string, message: string, meta: Record<string, string | number | boolean | null> = {}) =>
  new AppException('BUSINESS_RULE_VIOLATION', message, { meta: { rule: r, ...meta } });

type Urls = { provider?: 'stripe' | 'chapa' | 'arifpay'; successUrl?: string; cancelUrl?: string };

@Injectable()
export class CheckoutService {
  constructor(
    private readonly tx: BillingTransactionHost,
    private readonly subscriptions: SubscriptionsService,
    private readonly subscriptionRows: SubscriptionsRepository,
    private readonly invoices: InvoicesService,
    private readonly payments: PaymentsService,
  ) {}

  /** POST …/subscription/checkout: new paid subscription (free plans are activated directly). */
  async checkout(
    organizationId: string,
    req: { planPriceId: string } & Urls,
    ctx: PayContext,
  ): Promise<CheckoutSubscriptionResponse> {
    const price = await this.subscriptions.customerPrice(req.planPriceId);
    await this.subscriptions.ensureProvisioned(organizationId);
    if (price.amountMinor === 0n) {
      const res = await this.subscriptions.changePlan(organizationId, price.id, ctx.actor);
      return { subscription: res.subscription };
    }
    const live = await this.subscriptionRows.live(organizationId);
    if (live?.planPriceId === price.id) throw rule(BILLING_RULES.SAME_PLAN, 'This is already the current plan.');
    if (live && !this.startsNewPaid(live)) {
      throw rule(
        BILLING_RULES.CHECKOUT_NOT_APPLICABLE,
        live.planPrice.amountMinor > 0n && toStatus(live.status) === 'active'
          ? 'Use change-plan to upgrade or downgrade a paid subscription.'
          : 'Pay the open invoice of the subscription to restore it.',
        { status: toStatus(live.status) },
      );
    }
    return (await this.startNewPaid(organizationId, price, live?.id, req, ctx)).checkout;
  }

  /** POST …/subscription/change-plan: payment-free changes delegate; paid ones answer with invoice + checkout. */
  async changePlan(organizationId: string, req: ChangePlanRequest, ctx: PayContext): Promise<ChangePlanResponse> {
    const price = await this.subscriptions.customerPrice(req.planPriceId);
    await this.subscriptions.ensureProvisioned(organizationId);
    const live = await this.subscriptionRows.live(organizationId);
    const paidTarget = price.amountMinor > 0n;
    if (!live || !paidTarget || live.planPriceId === price.id)
      return this.subscriptions.changePlan(organizationId, price.id, ctx.actor);

    const status = toStatus(live.status);
    if (this.startsNewPaid(live)) {
      const checkout = await this.startNewPaid(organizationId, price, live.id, req, ctx);
      return this.paymentResponse(live, checkout);
    }
    if (status !== 'active') return this.subscriptions.changePlan(organizationId, price.id, ctx.actor); // 422 past_due…
    const downgrade = price.currency === live.currency && pricePerDay(price) < pricePerDay(live.planPrice);
    if (downgrade) return this.subscriptions.changePlan(organizationId, price.id, ctx.actor); // scheduled, no invoice
    const checkout = await this.startUpgrade(organizationId, live, price, req, ctx);
    return this.paymentResponse(live, checkout);
  }

  /** Free (active) or trialing subscriptions convert to a paid plan through a first-payment checkout. */
  private startsNewPaid(live: { status: string; planPrice: { amountMinor: bigint } }): boolean {
    const status = toStatus(live.status as never);
    return status === 'trialing' || (status === 'active' && live.planPrice.amountMinor === 0n);
  }

  private async startNewPaid(
    organizationId: string,
    price: PriceWithPlan,
    subscriptionId: string | undefined,
    urls: Urls,
    ctx: PayContext,
  ): Promise<{ checkout: CheckoutResponse; invoice: InvoiceView }> {
    const now = new Date();
    const intent: CheckoutIntent = { kind: 'new_subscription', planPriceId: price.id };
    const draft = await this.invoices.createDraft(
      {
        organizationId,
        planPriceId: price.id,
        ...(subscriptionId ? { subscriptionId } : {}),
        periodStart: now,
        periodEnd: addInterval(now, price.interval, price.intervalCount),
        metadata: { intent },
      },
      ctx.actor,
    );
    return this.finaliseAndPay(organizationId, draft.id, price, urls, ctx);
  }

  private async startUpgrade(
    organizationId: string,
    live: NonNullable<Awaited<ReturnType<SubscriptionsRepository['live']>>>,
    price: PriceWithPlan,
    urls: Urls,
    ctx: PayContext,
  ): Promise<{ checkout: CheckoutResponse; invoice: InvoiceView }> {
    const now = new Date();
    const currencyChanged = price.currency !== live.currency;
    const intervalChanged =
      price.interval !== live.planPrice.interval || price.intervalCount !== live.planPrice.intervalCount;
    const restartPeriod = currencyChanged || intervalChanged; // BILLING §7: new period starting now
    const newEnd = restartPeriod ? addInterval(now, price.interval, price.intervalCount) : live.currentPeriodEnd;
    const items: Parameters<InvoicesService['createDraftWithItems']>[0]['items'] = [];
    let net: number;
    if (currencyChanged) {
      // credits never cross currencies: the new price is billed in full
      net = Number(price.amountMinor);
      items.push(this.line('PRORATION', `${price.plan.name} (${price.currency})`, net, price.id, now, newEnd));
    } else {
      const p = prorate({
        oldAmountMinor: Number(live.planPrice.amountMinor),
        oldCurrency: live.currency,
        newAmountMinor: Number(price.amountMinor),
        newCurrency: price.currency,
        periodStart: live.currentPeriodStart,
        periodEnd: live.currentPeriodEnd,
        now,
        restartPeriod,
      });
      net = p.netMinor;
      if (p.creditMinor > 0) {
        items.push(
          this.line(
            'PRORATION',
            `Unused time on ${live.plan.name}`,
            -p.creditMinor,
            live.planPriceId,
            now,
            live.currentPeriodEnd,
          ),
        );
      }
      items.push(
        this.line('PRORATION', `${price.plan.name} (${price.currency})`, p.chargeMinor, price.id, now, newEnd),
      );
    }
    if (net <= 0) {
      throw rule(BILLING_RULES.PRORATION_NOT_POSITIVE, 'The prorated amount to charge is not positive.', {
        planPriceId: price.id,
        netMinor: net,
      });
    }
    const intent: CheckoutIntent = {
      kind: 'upgrade',
      planPriceId: price.id,
      fromPlanPriceId: live.planPriceId,
      subscriptionId: live.id,
      restartPeriod,
    };
    const draft = await this.invoices.createDraftWithItems(
      {
        organizationId,
        subscriptionId: live.id,
        currency: price.currency,
        items,
        periodStart: now,
        periodEnd: newEnd,
        metadata: { intent },
      },
      ctx.actor,
    );
    return this.finaliseAndPay(organizationId, draft.id, price, urls, ctx);
  }

  private line(
    type: 'PRORATION',
    description: string,
    amountMinor: number,
    planPriceId: string,
    periodStart: Date,
    periodEnd: Date,
  ) {
    return { type, description, amountMinor, planPriceId, periodStart, periodEnd };
  }

  private async finaliseAndPay(
    organizationId: string,
    invoiceId: string,
    price: PriceWithPlan,
    urls: Urls,
    ctx: PayContext,
  ): Promise<{ checkout: CheckoutResponse; invoice: InvoiceView }> {
    const invoice = await this.invoices.finalize(organizationId, invoiceId, ctx.actor);
    try {
      const checkout = await this.payments.pay(
        organizationId,
        invoice.id,
        {
          ...(urls.provider ? { provider: urls.provider } : {}),
          ...(urls.successUrl ? { successUrl: urls.successUrl } : {}),
          ...(urls.cancelUrl ? { cancelUrl: urls.cancelUrl } : {}),
        },
        ctx,
      );
      await this.tx.run((tx) =>
        requestAudit(tx, {
          organizationId,
          actor: ctx.actor,
          action: 'billing.checkout_started',
          resourceType: 'invoice',
          resourceId: invoice.id,
          metadata: {
            planPriceId: price.id,
            paymentId: checkout.paymentId,
            totalMinor: invoice.totalMinor,
            currency: invoice.currency,
          },
        }),
      );
      return { checkout, invoice };
    } catch (err) {
      // never leave an unpayable-looking invoice behind when the provider could not start the checkout
      await this.invoices
        .void(organizationId, invoice.id, ctx.actor, new Date(), 'checkout_failed')
        .catch(() => undefined);
      throw err;
    }
  }

  private paymentResponse(
    live: Parameters<typeof toSubscriptionView>[0],
    { checkout, invoice }: { checkout: CheckoutResponse; invoice: InvoiceView },
  ): ChangePlanResponse {
    const {
      id,
      number,
      status,
      currency,
      totalMinor,
      amountPaidMinor,
      amountDueMinor,
      periodStart,
      periodEnd,
      issuedAt,
      dueAt,
      paidAt,
      createdAt,
    } = invoice;
    return {
      subscription: toSubscriptionView(live),
      effective: 'immediate',
      invoice: {
        id,
        number,
        status,
        currency,
        totalMinor,
        amountPaidMinor,
        amountDueMinor,
        periodStart,
        periodEnd,
        issuedAt,
        dueAt,
        paidAt,
        createdAt,
      },
      checkoutUrl: checkout.checkoutUrl,
      checkout,
    };
  }
}
