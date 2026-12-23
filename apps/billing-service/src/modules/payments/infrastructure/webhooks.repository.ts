/** Data access of webhook ingestion: `webhook_events` is not tenant scoped (tenant is resolved while processing). */
import { Inject, Injectable } from '@nestjs/common';
import type { Payment, Prisma, WebhookEvent } from '@nexuscore/db-billing';

import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';

export type WebhookEventRow = WebhookEvent;
type DbProvider = WebhookEvent['provider'];

@Injectable()
export class WebhooksRepository {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  /** `INSERT … ON CONFLICT DO NOTHING`; true when this delivery was the first one. */
  async insertIfNew(data: Prisma.WebhookEventUncheckedCreateInput): Promise<boolean> {
    const { count } = await this.db.webhookEvent.createMany({ data: [data], skipDuplicates: true });
    return count === 1;
  }

  findByKey(provider: DbProvider, providerEventId: string): Promise<WebhookEventRow | null> {
    return this.db.webhookEvent.findUnique({ where: { provider_providerEventId: { provider, providerEventId } } });
  }

  find(id: string): Promise<WebhookEventRow | null> {
    return this.db.webhookEvent.findUnique({ where: { id } });
  }

  /** Claim: RECEIVED|FAILED → PROCESSING with attempts+1; false when someone else already handled it. */
  async claim(id: string): Promise<boolean> {
    const { count } = await this.db.webhookEvent.updateMany({
      where: { id, status: { in: ['RECEIVED', 'FAILED'] } },
      data: { status: 'PROCESSING', attempts: { increment: 1 } },
    });
    return count === 1;
  }

  async finish(id: string, data: Prisma.WebhookEventUncheckedUpdateInput): Promise<void> {
    await this.db.webhookEvent.update({ where: { id }, data });
  }

  /** Cross-tenant lookup by the provider's reference (the webhook payload carries no organization). */
  paymentByReference(provider: DbProvider, providerReference: string): Promise<Payment | null> {
    return this.db.payment.findFirst({ where: { provider, providerReference } });
  }

  /** Lookup by our payment id; the organization must match the one claimed by the (signed) event. */
  paymentById(provider: DbProvider, id: string, organizationId: string): Promise<Payment | null> {
    return this.db.payment.findFirst({ where: { id, provider, organizationId } });
  }

  list(
    where: Prisma.WebhookEventWhereInput,
    take: number,
    after?: { receivedAt: Date; id: string },
  ): Promise<WebhookEventRow[]> {
    return this.db.webhookEvent.findMany({
      where: {
        ...where,
        ...(after
          ? { OR: [{ receivedAt: { lt: after.receivedAt } }, { receivedAt: after.receivedAt, id: { lt: after.id } }] }
          : {}),
      },
      orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
      take,
    });
  }
}
