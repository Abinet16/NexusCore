/** Cross-tenant selectors of the renewal / collection scans (worker; return ids only) + per-tenant invoice lookups. */
import { Inject, Injectable } from '@nestjs/common';
import type { Invoice } from '@nexuscore/db-billing';

import { createTenantClient } from '../../../database/tenant-client.js';
import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';

@Injectable()
export class RenewalsRepository {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  /**
   * ACTIVE paid subscriptions whose period ends before `horizon`, not cancelling, whose NEXT price (the scheduled
   * downgrade target when it is effective by the period end, else the current price) is paid and that have no
   * non-void renewal invoice for the next period yet.
   */
  dueForRenewal(horizon: Date, limit: number) {
    return this.db.$queryRaw<{ id: string; organizationId: string }[]>`
      SELECT s.id, s.organization_id AS "organizationId"
      FROM subscriptions s
      JOIN plan_prices pp ON pp.id = s.plan_price_id
      LEFT JOIN plan_prices sp ON sp.id = s.scheduled_plan_price_id
      WHERE s.status = 'ACTIVE'
        AND NOT s.cancel_at_period_end
        AND s.current_period_end <= ${horizon}
        AND (CASE WHEN sp.id IS NOT NULL AND s.scheduled_change_at <= s.current_period_end
                  THEN sp.amount_minor ELSE pp.amount_minor END) > 0
        AND NOT EXISTS (
          SELECT 1 FROM invoices i
          WHERE i.subscription_id = s.id AND i.status <> 'VOID'
            AND i.period_start = s.current_period_end
            AND i.metadata -> 'intent' ->> 'kind' = 'renewal')
      ORDER BY s.current_period_end ASC
      LIMIT ${limit}`;
  }

  /** `pg_try_advisory_xact_lock` on a subscription's renewal: false when another worker is renewing it. */
  async tryLockRenewal(tx: BillingDbTransaction, subscriptionId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ ok: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${`renewal:${subscriptionId}`}, 0)) AS ok`;
    return rows[0]?.ok === true;
  }

  /** The non-void renewal invoice of a subscription for the period starting at `periodStart`. */
  renewalInvoice(
    tx: BillingDbTransaction,
    organizationId: string,
    subscriptionId: string,
    periodStart: Date,
  ): Promise<Invoice | null> {
    return createTenantClient(tx, organizationId).invoice.findFirst({
      where: {
        subscriptionId,
        periodStart,
        status: { not: 'VOID' },
        metadata: { path: ['intent', 'kind'], equals: 'renewal' },
      },
    });
  }

  /** OPEN renewal invoices of live subscriptions, least recently checked first (fairness under the batch limit). */
  openRenewalInvoices(limit: number) {
    return this.db.invoice.findMany({
      where: {
        status: 'OPEN',
        amountDueMinor: { gt: 0 },
        metadata: { path: ['intent', 'kind'], equals: 'renewal' },
        subscription: { status: { in: ['ACTIVE', 'PAST_DUE'] } },
      },
      select: { id: true, organizationId: true },
      orderBy: { updatedAt: 'asc' },
      take: limit,
    });
  }
}
