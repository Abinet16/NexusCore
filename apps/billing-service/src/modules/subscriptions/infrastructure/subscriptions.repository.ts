/**
 * Subscription data access (BILLING §3). Tenant reads/writes through the tenant-scoped client; the
 * lifecycle selectors scan across tenants on purpose (worker jobs) and only return ids + organization ids.
 */
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, SubscriptionStatus as DbStatus } from '@nexuscore/db-billing';

import { createTenantClient } from '../../../database/tenant-client.js';
import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';
import { LIVE_DB_STATUSES } from '../../entitlements/infrastructure/entitlements.repository.js';

const priceSelect = {
  id: true,
  currency: true,
  amountMinor: true,
  interval: true,
  intervalCount: true,
  isActive: true,
};

export const subscriptionSelect = {
  id: true,
  organizationId: true,
  status: true,
  planId: true,
  planPriceId: true,
  currency: true,
  trialStartsAt: true,
  trialEndsAt: true,
  currentPeriodStart: true,
  currentPeriodEnd: true,
  cancelAtPeriodEnd: true,
  cancelledAt: true,
  endedAt: true,
  pastDueAt: true,
  suspendedAt: true,
  scheduledPlanPriceId: true,
  scheduledChangeAt: true,
  version: true,
  createdAt: true,
  plan: { select: { id: true, key: true, name: true, trialDays: true } },
  planPrice: { select: priceSelect },
  scheduledPlanPrice: { select: { ...priceSelect, plan: { select: { id: true, key: true, name: true } } } },
} as const satisfies Prisma.SubscriptionSelect;

export type SubscriptionRecord = Prisma.SubscriptionGetPayload<{ select: typeof subscriptionSelect }>;

export const priceWithPlanSelect = {
  ...priceSelect,
  plan: { select: { id: true, key: true, name: true, trialDays: true, isActive: true, isPublic: true } },
} as const satisfies Prisma.PlanPriceSelect;
export type PriceWithPlan = Prisma.PlanPriceGetPayload<{ select: typeof priceWithPlanSelect }>;

export type SubscriptionUpdate = Omit<Prisma.SubscriptionUncheckedUpdateManyInput, 'organizationId' | 'version'>;

export interface NewSubscription {
  planId: string;
  planPriceId: string;
  status: DbStatus;
  currency: string;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  trialStartsAt?: Date | null;
  trialEndsAt?: Date | null;
}

export interface NewSubscriptionEvent {
  subscriptionId: string;
  fromStatus: DbStatus | null;
  toStatus: DbStatus;
  reason: string;
  actorType: 'USER' | 'PLATFORM_ADMIN' | 'SYSTEM';
  actorUserId: string | null;
  metadata?: Prisma.InputJsonValue;
}

@Injectable()
export class SubscriptionsRepository {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  private client(tx?: BillingDbTransaction): BillingDbTransaction {
    return tx ?? (this.db as unknown as BillingDbTransaction);
  }

  live(organizationId: string, tx?: BillingDbTransaction): Promise<SubscriptionRecord | null> {
    return createTenantClient(this.client(tx), organizationId).subscription.findFirst({
      where: { status: { in: LIVE_DB_STATUSES } },
      select: subscriptionSelect,
    });
  }

  /** Latest subscription of any status (for "current" views after cancellation / expiry). */
  latest(organizationId: string, tx?: BillingDbTransaction): Promise<SubscriptionRecord | null> {
    return createTenantClient(this.client(tx), organizationId).subscription.findFirst({
      orderBy: { createdAt: 'desc' },
      select: subscriptionSelect,
    });
  }

  byId(organizationId: string, id: string, tx?: BillingDbTransaction): Promise<SubscriptionRecord | null> {
    return createTenantClient(this.client(tx), organizationId).subscription.findUnique({
      where: { id },
      select: subscriptionSelect,
    });
  }

  /** Platform-admin lookup across tenants (explicitly unscoped; the caller is a platform admin). */
  organizationOf(id: string): Promise<{ organizationId: string } | null> {
    return this.db.subscription.findUnique({ where: { id }, select: { organizationId: true } });
  }

  priceWithPlan(priceId: string, tx?: BillingDbTransaction): Promise<PriceWithPlan | null> {
    return this.client(tx).planPrice.findUnique({ where: { id: priceId }, select: priceWithPlanSelect });
  }

  async create(tx: BillingDbTransaction, organizationId: string, data: NewSubscription): Promise<SubscriptionRecord> {
    return createTenantClient(tx, organizationId).subscription.create({
      data: { organizationId, ...data },
      select: subscriptionSelect,
    });
  }

  /** Optimistic update (`version` must match); returns false when the row changed meanwhile. */
  async updateVersioned(
    tx: BillingDbTransaction,
    organizationId: string,
    id: string,
    version: number,
    data: SubscriptionUpdate,
  ): Promise<boolean> {
    const { count } = await createTenantClient(tx, organizationId).subscription.updateMany({
      where: { id, version },
      data: { ...data, version: { increment: 1 } },
    });
    return count === 1;
  }

  async insertEvent(tx: BillingDbTransaction, organizationId: string, event: NewSubscriptionEvent): Promise<void> {
    await createTenantClient(tx, organizationId).subscriptionEvent.create({ data: { organizationId, ...event } });
  }

  /** One trial per organization (BILLING §3.2): account marker or any historical TRIALING entry. */
  async trialUsed(tx: BillingDbTransaction, organizationId: string): Promise<boolean> {
    const db = createTenantClient(tx, organizationId);
    const [account, trials] = await Promise.all([
      db.billingAccount.findUnique({ where: { organizationId }, select: { trialUsedAt: true } }),
      db.subscriptionEvent.count({ where: { toStatus: 'TRIALING' } }),
    ]);
    return Boolean(account?.trialUsedAt) || trials > 0;
  }

  async markTrialUsed(tx: BillingDbTransaction, organizationId: string, at: Date): Promise<void> {
    await createTenantClient(tx, organizationId).billingAccount.update({
      where: { organizationId },
      data: { trialUsedAt: at },
    });
  }

  async history(organizationId: string, page: number, pageSize: number) {
    const db = createTenantClient(this.db as unknown as BillingDbTransaction, organizationId);
    const [rows, total] = await Promise.all([
      db.subscriptionEvent.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.subscriptionEvent.count(),
    ]);
    return { rows, total };
  }

  async adminList(query: {
    page: number;
    pageSize: number;
    status?: DbStatus;
    planKey?: string;
    organizationId?: string;
  }) {
    const where: Prisma.SubscriptionWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.planKey ? { plan: { key: query.planKey } } : {}),
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.subscription.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: { ...subscriptionSelect, account: { select: { organizationName: true } } },
      }),
      this.db.subscription.count({ where }),
    ]);
    return { rows, total };
  }

  // ---- lifecycle selectors (worker; cross-tenant by design) ------------------------------------------

  dueTrials(now: Date, limit: number) {
    return this.db.subscription.findMany({
      where: { status: 'TRIALING', trialEndsAt: { lte: now } },
      select: { id: true, organizationId: true },
      orderBy: { trialEndsAt: 'asc' },
      take: limit,
    });
  }

  /** ACTIVE subscriptions whose period ended (cancel at period end, scheduled change, free renewal). */
  duePeriodEnds(now: Date, limit: number) {
    return this.db.subscription.findMany({
      where: { status: 'ACTIVE', currentPeriodEnd: { lte: now } },
      select: { id: true, organizationId: true },
      orderBy: { currentPeriodEnd: 'asc' },
      take: limit,
    });
  }

  /** ACTIVE subscriptions with an OPEN invoice past its due date (renewal unpaid → past_due). */
  async overdue(now: Date, limit: number) {
    const rows = await this.db.invoice.findMany({
      where: { status: 'OPEN', dueAt: { lte: now }, subscription: { status: 'ACTIVE' } },
      select: { subscriptionId: true, organizationId: true },
      distinct: ['subscriptionId'],
      take: limit,
    });
    return rows.filter((r): r is { subscriptionId: string; organizationId: string } => r.subscriptionId !== null);
  }

  pastDueSince(before: Date, limit: number) {
    return this.db.subscription.findMany({
      where: { status: 'PAST_DUE', pastDueAt: { lte: before } },
      select: { id: true, organizationId: true },
      take: limit,
    });
  }

  suspendedSince(before: Date, limit: number) {
    return this.db.subscription.findMany({
      where: { status: 'SUSPENDED', suspendedAt: { lte: before } },
      select: { id: true, organizationId: true },
      take: limit,
    });
  }

  async hasOverdueInvoice(tx: BillingDbTransaction, organizationId: string, subscriptionId: string, now: Date) {
    const count = await createTenantClient(tx, organizationId).invoice.count({
      where: { subscriptionId, status: 'OPEN', dueAt: { lte: now } },
    });
    return count > 0;
  }

  /** Suspension expiry: open invoices of the subscription become UNCOLLECTIBLE (BILLING §7, §8). */
  async markOpenInvoicesUncollectible(tx: BillingDbTransaction, organizationId: string, subscriptionId: string) {
    const { count } = await createTenantClient(tx, organizationId).invoice.updateMany({
      where: { subscriptionId, status: 'OPEN' },
      data: { status: 'UNCOLLECTIBLE' },
    });
    return count;
  }
}
