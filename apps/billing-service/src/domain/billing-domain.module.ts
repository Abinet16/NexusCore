/**
 * BillingDomainModule — the billing domain as a library for the worker (ARCHITECTURE §5.3, §9; ADR-0012).
 *
 * Exposes the `billing` Prisma client (role `nexus_billing`, schema `billing`) and the billing domain's
 * integration-event handlers (run by the worker on `events.billing`). No HTTP controllers.
 * Handlers: `billing.org-provisioning` (organization.created → billing account + default plan; P3-5/M1).
 */
import {
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '@nexuscore/db-billing';
import type { HealthIndicator } from '@nexuscore/service-kit';

import { createBillingSystemClient } from '../database/tenant-client.js';
import { AccountProvisioningService } from '../modules/accounts/application/account-provisioning.service.js';
import { createOrgProvisioningHandler } from '../modules/accounts/events/org-provisioning.handler.js';
import { createInvoicePdfHandler } from '../modules/invoices/events/invoice-pdf.handler.js';
import { LocalInvoicePdfStore } from '../modules/invoices/infrastructure/invoice-pdf-store.js';
import { PaymentProviderRegistry } from '../modules/payments/domain/provider-registry.js';
import { PAYMENT_PROVIDER_REGISTRY } from '../modules/payments/payments.tokens.js';
import { buildProviders } from '../modules/payments/payments.providers.js';
import { BILLING_DOMAIN_PROVIDERS, BILLING_WORKER_PAYMENT_PROVIDERS } from './billing-domain.providers.js';
import type { BillingEventHandler } from './billing-event-handler.js';
import { BILLING_DB, type BillingDbClient } from './tokens.js';

export { BILLING_DB, type BillingDbClient, BillingTransactionHost } from './tokens.js';

export type { BillingDbTransaction, BillingEventHandler } from './billing-event-handler.js';

export const BILLING_EVENT_HANDLERS = Symbol.for('nexuscore.billing-domain.event-handlers');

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

/** Billing-domain event handlers (consumer name → effect). */
export const billingEventHandlers = (provisioning: AccountProvisioningService): readonly BillingEventHandler[] => [
  createOrgProvisioningHandler(provisioning),
];

export interface BillingDomainOptions {
  /** `BILLING_DATABASE_URL` (role `nexus_billing`, `?schema=billing`). */
  databaseUrl: string;
  /** Additional handlers (tests, feature flags); appended to {@link billingEventHandlers}. */
  /** Local directory for rendered invoice PDFs; when unset the `invoice.render-pdf` handler is not registered. */
  invoicePdfDir?: string;
  extraEventHandlers?: readonly BillingEventHandler[];
  /** Provider credentials (same keys as billing-service); without them the worker has no payment providers. */
  paymentProviders?: Parameters<typeof buildProviders>[0];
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
          // SYSTEM client (RLS bypass, MULTI-TENANCY §8.3): the worker's billing handlers/scans cross tenants.
          useFactory: () =>
            createBillingSystemClient(new PrismaClient({ datasourceUrl: options.databaseUrl, log: ['warn', 'error'] })),
        },
        ...BILLING_DOMAIN_PROVIDERS,
        ...BILLING_WORKER_PAYMENT_PROVIDERS,
        {
          provide: PAYMENT_PROVIDER_REGISTRY,
          useFactory: () =>
            new PaymentProviderRegistry(options.paymentProviders ? buildProviders(options.paymentProviders) : []),
        },
        {
          provide: BILLING_EVENT_HANDLERS,
          inject: [AccountProvisioningService],
          useFactory: (provisioning: AccountProvisioningService) => [
            ...billingEventHandlers(provisioning),
            ...(options.invoicePdfDir
              ? [createInvoicePdfHandler(new LocalInvoicePdfStore(options.invoicePdfDir))]
              : []),
            ...(options.extraEventHandlers ?? []),
          ],
        },
        BillingDbLifecycle,
        BillingDomainDbHealthIndicator,
      ],
      exports: [
        BILLING_DB,
        BILLING_EVENT_HANDLERS,
        BillingDomainDbHealthIndicator,
        PAYMENT_PROVIDER_REGISTRY,
        ...BILLING_DOMAIN_PROVIDERS,
        ...BILLING_WORKER_PAYMENT_PROVIDERS,
      ],
    };
  }
}
