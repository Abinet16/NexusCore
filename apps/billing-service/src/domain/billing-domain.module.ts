/**
 * BillingDomainModule — the billing domain as a library for the worker (ARCHITECTURE §5.3, §9; ADR-0012).
 *
 * Exposes the `billing` Prisma client (role `nexus_billing`, schema `billing`) and the billing domain's
 * integration-event handlers (run by the worker on `events.billing`). No HTTP controllers.
 * Business handlers are added by their owning modules (P5+); P2-9 ships none.
 */
import {
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { type Prisma, PrismaClient } from '@nexuscore/db-billing';
import type { HealthIndicator, IntegrationEventHandler } from '@nexuscore/service-kit';

export const BILLING_DB = Symbol.for('nexuscore.billing-domain.db');
export const BILLING_EVENT_HANDLERS = Symbol.for('nexuscore.billing-domain.event-handlers');

export type BillingDbClient = PrismaClient;
export type BillingDbTransaction = Prisma.TransactionClient;
export type BillingEventHandler = IntegrationEventHandler<BillingDbTransaction>;

/** Readiness probe: the connection lands in schema `billing` and the role can read its own tables. */
export async function verifyBillingDatabase(client: Pick<PrismaClient, '$queryRaw'>): Promise<void> {
  const [row] = await client.$queryRaw<{ schema: string }[]>`SELECT current_schema() AS schema`;
  if (row?.schema !== 'billing') throw new Error(`connected to schema "${row?.schema}", expected "billing"`);
  await client.$queryRaw`SELECT 1 FROM outbox_events LIMIT 1`;
}

@Injectable()
class BillingDbLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  async onModuleInit(): Promise<void> {
    // Do not crash on boot: readiness reports the database as down until it is reachable.
    await this.db.$connect().catch(() => undefined);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.db.$disconnect();
  }
}

@Injectable()
export class BillingDomainDbHealthIndicator implements HealthIndicator {
  readonly name = 'billingDb';
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  check(): Promise<void> {
    return verifyBillingDatabase(this.db);
  }
}

/** Billing-domain event handlers (consumer name → effect). Empty until P5 modules contribute handlers. */
export const billingEventHandlers: readonly BillingEventHandler[] = [];

export interface BillingDomainOptions {
  /** `BILLING_DATABASE_URL` (role `nexus_billing`, `?schema=billing`). */
  databaseUrl: string;
  /** Additional handlers (tests, feature flags); appended to {@link billingEventHandlers}. */
  extraEventHandlers?: readonly BillingEventHandler[];
}

@Module({})
export class BillingDomainModule {
  static forRoot(options: BillingDomainOptions): DynamicModule {
    return {
      module: BillingDomainModule,
      global: true,
      providers: [
        {
          provide: BILLING_DB,
          useFactory: () => new PrismaClient({ datasourceUrl: options.databaseUrl, log: ['warn', 'error'] }),
        },
        { provide: BILLING_EVENT_HANDLERS, useValue: [...billingEventHandlers, ...(options.extraEventHandlers ?? [])] },
        BillingDbLifecycle,
        BillingDomainDbHealthIndicator,
      ],
      exports: [BILLING_DB, BILLING_EVENT_HANDLERS, BillingDomainDbHealthIndicator],
    };
  }
}
