/**
 * Renewals, collection and reconciliation scans (BILLING §5.4, §7; worker queue `billing.lifecycle`).
 *
 *   renewal-scan     ACTIVE paid subscriptions ending within `leadHours` → ONE renewal invoice per
 *                    (subscription, period start): DRAFT → OPEN (`invoices.metadata.intent` = renewal). A scheduled
 *                    downgrade effective at the period end is billed instead of the current plan and applied when
 *                    the invoice is paid (PaidInvoiceIntentService). Serialised per subscription by a try-advisory
 *                    lock + the "no non-void renewal invoice for this period" check, so concurrent workers/scans
 *                    cannot double-bill.
 *   collect-scan     OPEN renewal invoices → off-session charge of the saved method (attempts at issue, then due
 *                    +1/+3/+5 days, `invoice:<id>:attempt:<n>`); no method → invoice stays open and a
 *                    `notification.requested` (`billing.invoice_payment_due`) goes to the billing contacts once.
 *                    Unpaid past due → grace-scan (past_due, suspended) as before.
 *   reconcile-scan   in-flight payments older than `minAgeMinutes` → provider.verifyPayment → applyResult. Rows
 *                    are claimed with FOR UPDATE SKIP LOCKED; provider errors hand the claim back (retried next scan).
 */
import { Inject, Injectable } from '@nestjs/common';
import { EVENT_TYPES, type NotificationRequestedEvent, type PaymentProviderKey } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import { LOGGER, writeOutboxEvent } from '@nexuscore/service-kit';

import { BillingTransactionHost } from '../../../domain/tokens.js';
import { InvoicesService } from '../../invoices/application/invoices.service.js';
import { PaymentsService } from '../../payments/application/payments.service.js';
import { PaymentProviderRegistry } from '../../payments/domain/provider-registry.js';
import { PaymentsRepository } from '../../payments/infrastructure/payments.repository.js';
import { PAYMENT_PROVIDER_REGISTRY } from '../../payments/payments.tokens.js';
import { BillingSettingsRepository } from '../../settings/infrastructure/billing-settings.repository.js';
import { SYSTEM_ACTOR } from '../../shared/billing-actor.js';
import { addDays, addInterval } from '../../subscriptions/domain/periods.js';
import { SubscriptionsRepository } from '../../subscriptions/infrastructure/subscriptions.repository.js';
import {
  MAX_COLLECTION_ATTEMPTS,
  NO_REFERENCE_TIMEOUT_MS,
  needsRenewalInvoice,
  reconcileCutoff,
  renewalPriceChoice,
} from '../domain/renewal-schedule.js';
import { RenewalsRepository } from '../infrastructure/renewals.repository.js';

export const RENEWAL_JOBS = {
  RENEWAL_SCAN: 'subscription.renewal-scan',
  COLLECT_SCAN: 'invoice.collect-scan',
  RECONCILE_SCAN: 'payment.reconcile-scan',
} as const;

export interface RenewalScanOptions {
  /** Create the renewal invoice this many hours before the period ends. */
  leadHours?: number;
  batchSize?: number;
}
export interface ReconcileScanOptions {
  minAgeMinutes?: number;
  batchSize?: number;
}
export interface RenewalScanResult {
  created: number;
  skipped: number;
  failed: number;
}
export interface CollectScanResult {
  charged: number;
  failed: number;
  noMethod: number;
  skipped: number;
}
export interface ReconcileScanResult {
  applied: number;
  unchanged: number;
  failed: number;
}

const DEFAULT_LEAD_HOURS = 1;
const DEFAULT_BATCH = 100;
const DEFAULT_MIN_AGE_MINUTES = 10;

@Injectable()
export class RenewalsService {
  constructor(
    private readonly tx: BillingTransactionHost,
    private readonly repo: RenewalsRepository,
    private readonly subscriptions: SubscriptionsRepository,
    private readonly invoices: InvoicesService,
    private readonly payments: PaymentsService,
    private readonly paymentsRepo: PaymentsRepository,
    private readonly settings: BillingSettingsRepository,
    @Inject(PAYMENT_PROVIDER_REGISTRY) private readonly registry: PaymentProviderRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async renewalScan(now = new Date(), options: RenewalScanOptions = {}): Promise<RenewalScanResult> {
    const leadHours = options.leadHours ?? DEFAULT_LEAD_HOURS;
    const horizon = new Date(now.getTime() + leadHours * 3_600_000);
    const due = await this.repo.dueForRenewal(horizon, options.batchSize ?? DEFAULT_BATCH);
    const result: RenewalScanResult = { created: 0, skipped: 0, failed: 0 };
    for (const candidate of due) {
      try {
        if (await this.renew(candidate.organizationId, candidate.id, now, leadHours)) result.created++;
        else result.skipped++;
      } catch (error) {
        result.failed++;
        this.logger.error(
          { err: error, job: RENEWAL_JOBS.RENEWAL_SCAN, subscriptionId: candidate.id },
          'renewal failed',
        );
      }
    }
    return result;
  }

  /** @returns true when a renewal invoice was created or completed (DRAFT → OPEN) by this call. */
  private async renew(organizationId: string, subscriptionId: string, now: Date, leadHours: number): Promise<boolean> {
    return this.tx.run(
      async (tx) => {
        if (!(await this.repo.tryLockRenewal(tx, subscriptionId))) return false;
        const sub = await this.subscriptions.byId(organizationId, subscriptionId, tx);
        if (!sub) return false;
        const { price, isScheduledChange } = renewalPriceChoice(
          sub.planPrice,
          sub.scheduledPlanPrice,
          sub.scheduledChangeAt,
          sub.currentPeriodEnd,
        );
        if (!needsRenewalInvoice({ ...sub, nextAmountMinor: price.amountMinor }, now, leadHours)) return false;
        const periodStart = sub.currentPeriodEnd;
        const terms = (await this.settings.read(tx)).paymentTermsDays;
        const dueAt = addDays(periodStart, terms);
        const existing = await this.repo.renewalInvoice(tx, organizationId, sub.id, periodStart);
        if (existing && existing.status !== 'DRAFT') return false; // already issued for this period
        let invoiceId = existing?.id; // a DRAFT left by a crashed run is finished, not duplicated
        if (!invoiceId) {
          const draft = await this.invoices.createDraft(
            {
              organizationId,
              planPriceId: price.id,
              subscriptionId: sub.id,
              periodStart,
              periodEnd: addInterval(periodStart, price.interval, price.intervalCount),
              metadata: {
                intent: {
                  kind: 'renewal',
                  planPriceId: price.id,
                  subscriptionId: sub.id,
                  periodStart: periodStart.toISOString(),
                  periodEnd: addInterval(periodStart, price.interval, price.intervalCount).toISOString(),
                },
                ...(isScheduledChange ? { scheduledDowngrade: true } : {}),
              },
            },
            SYSTEM_ACTOR,
          );
          invoiceId = draft.id;
        }
        await this.invoices.finalize(organizationId, invoiceId, SYSTEM_ACTOR, now, { dueAt });
        return true;
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
  }

  async collectScan(now = new Date(), options: { batchSize?: number } = {}): Promise<CollectScanResult> {
    const open = await this.repo.openRenewalInvoices(options.batchSize ?? DEFAULT_BATCH);
    const result: CollectScanResult = { charged: 0, failed: 0, noMethod: 0, skipped: 0 };
    for (const candidate of open) {
      try {
        const outcome = await this.payments.attemptSavedCharge(candidate.organizationId, candidate.id, now);
        if (outcome.kind === 'skipped') {
          result.skipped++;
          if (outcome.reason !== 'locked') await this.stamp(candidate.organizationId, candidate.id, now);
        } else if (outcome.kind === 'no_method') {
          result.noMethod++;
          await this.stamp(candidate.organizationId, candidate.id, now, { notifyDue: true });
        } else if (outcome.kind === 'charged') {
          result.charged++;
        } else {
          result.failed++;
          await this.stamp(candidate.organizationId, candidate.id, now, { failed: outcome });
        }
      } catch (error) {
        result.failed++;
        this.logger.error({ err: error, job: RENEWAL_JOBS.COLLECT_SCAN, invoiceId: candidate.id }, 'collection failed');
      }
    }
    return result;
  }

  /**
   * Records the check on the invoice (`metadata.collection`, also moves it to the back of the scan queue) and emits
   * the notifications: payment due (once) when nobody could be charged, payment failed after a declined attempt.
   */
  private async stamp(
    organizationId: string,
    invoiceId: string,
    now: Date,
    what: { notifyDue?: boolean; failed?: { attempt: number; failureCode: string } } = {},
  ): Promise<void> {
    await this.tx.run(async (tx) => {
      if (!(await this.paymentsRepo.lockInvoice(tx, organizationId, invoiceId))) return;
      const invoice = await this.paymentsRepo.invoice(tx, organizationId, invoiceId);
      if (!invoice || invoice.status !== 'OPEN') return;
      const meta = (invoice.metadata ?? {}) as Record<string, unknown>;
      const collection = { ...((meta.collection as Record<string, unknown> | undefined) ?? {}) };
      collection.lastCheckedAt = now.toISOString();
      const notify = async (type: string, title: string, body: string) => {
        const due = invoice.dueAt ? ` (due ${invoice.dueAt.toISOString().slice(0, 10)})` : '';
        await writeOutboxEvent<NotificationRequestedEvent['type'], NotificationRequestedEvent['payload']>(tx, {
          source: 'billing-service',
          type: EVENT_TYPES.NOTIFICATION_REQUESTED,
          aggregateType: 'invoice',
          aggregateId: invoiceId,
          organizationId,
          actor: { type: 'system' },
          payload: {
            recipients: { kind: 'billing_contacts' },
            type,
            title,
            body: `${body}${due}`,
            actionUrl: '/billing',
            data: { invoiceId, ...(invoice.number ? { number: invoice.number } : {}) },
            channels: ['in_app', 'email'],
          },
        });
      };
      if (what.notifyDue && !collection.dueNotifiedAt) {
        collection.dueNotifiedAt = now.toISOString();
        await notify(
          'billing.invoice_payment_due',
          'Payment due',
          `Invoice ${invoice.number ?? ''} for your subscription renewal is awaiting payment. Pay it from the billing page to keep your plan.`,
        );
      }
      if (what.failed) {
        collection.lastFailure = { attempt: what.failed.attempt, code: what.failed.failureCode, at: now.toISOString() };
        await notify(
          'billing.payment_failed',
          'Payment failed',
          `We could not charge your saved payment method for invoice ${invoice.number ?? ''} (attempt ${what.failed.attempt} of ${MAX_COLLECTION_ATTEMPTS}).`,
        );
      }
      await this.paymentsRepo.updateInvoice(tx, organizationId, invoiceId, {
        metadata: { ...meta, collection } as never,
      });
    });
  }

  async reconcileScan(now = new Date(), options: ReconcileScanOptions = {}): Promise<ReconcileScanResult> {
    const cutoff = reconcileCutoff(now, options.minAgeMinutes ?? DEFAULT_MIN_AGE_MINUTES);
    const claimed = await this.paymentsRepo.claimStale(cutoff, options.batchSize ?? DEFAULT_BATCH);
    const result: ReconcileScanResult = { applied: 0, unchanged: 0, failed: 0 };
    for (const row of claimed) {
      try {
        if (!row.provider_reference) {
          // provider timeout during create: nothing to look up → fail the attempt after an hour (BILLING §5.4)
          if (await this.noReferenceExpired(row.organization_id, row.id, now)) {
            const out = await this.payments.applyResult(row.organization_id, row.id, undefined, SYSTEM_ACTOR, {
              status: 'FAILED',
              failureCode: 'provider_timeout',
              failureMessage: 'The provider never confirmed the payment.',
            });
            if (out.changed) result.applied++;
            else result.unchanged++;
          } else {
            await this.paymentsRepo.releaseClaim(row.id, row.prev);
            result.unchanged++;
          }
          continue;
        }
        const provider = this.registry.get(row.provider.toLowerCase() as PaymentProviderKey);
        if (!provider) {
          await this.paymentsRepo.releaseClaim(row.id, row.prev);
          result.failed++;
          this.logger.warn({ paymentId: row.id, provider: row.provider }, 'reconcile: provider not configured');
          continue;
        }
        const verified = await provider.verifyPayment({ paymentId: row.id, providerReference: row.provider_reference });
        const out = await this.payments.applyResult(row.organization_id, row.id, verified, SYSTEM_ACTOR);
        if (out.changed) result.applied++;
        else result.unchanged++;
      } catch (error) {
        result.failed++;
        await this.paymentsRepo.releaseClaim(row.id, row.prev).catch(() => undefined);
        this.logger.error(
          { err: error, job: RENEWAL_JOBS.RECONCILE_SCAN, paymentId: row.id },
          'reconcile failed; retry next scan',
        );
      }
    }
    return result;
  }

  private async noReferenceExpired(organizationId: string, paymentId: string, now: Date): Promise<boolean> {
    const payment = await this.paymentsRepo.find(organizationId, paymentId);
    return !!payment && now.getTime() - payment.createdAt.getTime() >= NO_REFERENCE_TIMEOUT_MS;
  }
}
