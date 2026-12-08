/**
 * DI tokens of the billing domain, shared by billing-service (HTTP) and the worker (domain library).
 * In billing-service `BILLING_DB` is the PrismaService; in the worker it is BillingDomainModule's own client.
 */
import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@nexuscore/db-billing';

import type { BillingDbTransaction } from './billing-event-handler.js';

export const BILLING_DB = Symbol.for('nexuscore.billing-domain.db');

export type BillingDbClient = PrismaClient;

/**
 * Interactive transactions for billing application services (MULTI-TENANCY §4.2): services never touch the
 * Prisma client directly, they run a unit of work here and hand `tx` to repositories and the outbox writer.
 */
@Injectable()
export class BillingTransactionHost {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  run<R>(fn: (tx: BillingDbTransaction) => Promise<R>, options?: { timeout?: number; maxWait?: number }): Promise<R> {
    return this.db.$transaction(fn, options);
  }
}
