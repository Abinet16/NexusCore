import type { Prisma } from '@nexuscore/db-core';
import type { IntegrationEventHandler } from '@nexuscore/service-kit';

/** A `core` interactive-transaction client (role `nexus_core`). */
export type CoreDbTransaction = Prisma.TransactionClient;
/** Core-domain integration-event consumer executed by the worker inside `consumeOnce`. */
export type CoreEventHandler = IntegrationEventHandler<CoreDbTransaction>;
