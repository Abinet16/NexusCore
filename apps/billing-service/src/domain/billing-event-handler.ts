import type { Prisma } from '@nexuscore/db-billing';
import type { IntegrationEventHandler } from '@nexuscore/service-kit';

/** A `billing` interactive-transaction client (role `nexus_billing`). */
export type BillingDbTransaction = Prisma.TransactionClient;
/** Billing-domain integration-event consumer executed by the worker inside `consumeOnce`. */
export type BillingEventHandler = IntegrationEventHandler<BillingDbTransaction>;
