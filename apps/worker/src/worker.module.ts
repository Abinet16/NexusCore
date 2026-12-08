import { type DynamicModule, Module } from '@nestjs/common';
import {
  BILLING_DB,
  BILLING_EVENT_HANDLERS,
  type BillingDbClient,
  BillingDomainDbHealthIndicator,
  type BillingEventHandler,
  BillingDomainModule,
} from '@nexuscore/billing-service/domain';
import {
  CORE_DB,
  CORE_EVENT_HANDLERS,
  CORE_NOTIFICATION_HANDLERS,
  type CoreDbClient,
  CoreDomainDbHealthIndicator,
  type CoreEventHandler,
  CoreDomainModule,
  type Mailer,
} from '@nexuscore/core-api/domain';
import type { Logger } from '@nexuscore/observability';
import {
  HealthModule,
  RedisHealthIndicator,
  RedisModule,
  ServiceConfigModule,
  ServiceKitCoreModule,
} from '@nexuscore/service-kit';

import type { WorkerConfig } from './config/worker.config.js';
import { DomainEventConsumer } from './events/domain-event-consumer.js';
import { type OutboxRelayClient, OutboxRelay } from './outbox/outbox-relay.js';
import { QueueRegistry } from './queues/queue-registry.js';
import { DOMAIN_RUNTIMES, type DomainRuntime, QueueWorkersService } from './queues/queue-workers.service.js';
import { DOMAIN_EVENT_QUEUES, NOTIFICATIONS_QUEUE } from './queues/queues.js';

export interface WorkerModuleOptions {
  /** Extra consumers per domain (integration tests). */
  extraHandlers?: { core?: readonly CoreEventHandler[]; billing?: readonly BillingEventHandler[] };
  /** Replaces the SMTP mailer (tests). */
  mailer?: Mailer;
}

/**
 * Worker root module (ARCHITECTURE §9): both domain libraries (each with its own Prisma client and DB
 * role), BullMQ producers/workers, and a health-only HTTP surface (:4400, /health/live, /health/ready
 * = core DB + billing DB + Redis).
 */
@Module({})
export class WorkerModule {
  static forRoot(config: WorkerConfig, logger: Logger, options: WorkerModuleOptions = {}): DynamicModule {
    const relayOptions = (domain: DomainRuntime['domain'], db: OutboxRelayClient, publisher: QueueRegistry) => ({
      domain,
      db,
      publisher,
      logger,
      batchSize: config.OUTBOX_RELAY_BATCH_SIZE,
      maxAttempts: config.OUTBOX_MAX_ATTEMPTS,
    });
    return {
      module: WorkerModule,
      imports: [
        ServiceConfigModule.forRoot(config),
        ServiceKitCoreModule.forRoot({ logger }),
        RedisModule.forRootAsync({ useFactory: () => ({ url: config.REDIS_URL, connectionName: 'worker' }) }),
        CoreDomainModule.forRoot({
          databaseUrl: config.CORE_DATABASE_URL,
          mail: { smtpUrl: config.SMTP_URL, from: config.MAIL_FROM },
          ...(options.mailer ? { mailer: options.mailer } : {}),
          ...(options.extraHandlers?.core ? { extraEventHandlers: options.extraHandlers.core } : {}),
        }),
        BillingDomainModule.forRoot({
          databaseUrl: config.BILLING_DATABASE_URL,
          ...(options.extraHandlers?.billing ? { extraEventHandlers: options.extraHandlers.billing } : {}),
        }),
        HealthModule.forRoot({
          indicators: [CoreDomainDbHealthIndicator, BillingDomainDbHealthIndicator, RedisHealthIndicator],
        }),
      ],
      providers: [
        QueueRegistry,
        {
          provide: DOMAIN_RUNTIMES,
          inject: [
            CORE_DB,
            CORE_EVENT_HANDLERS,
            CORE_NOTIFICATION_HANDLERS,
            BILLING_DB,
            BILLING_EVENT_HANDLERS,
            QueueRegistry,
          ],
          useFactory: (
            coreDb: CoreDbClient,
            coreHandlers: CoreEventHandler[],
            notificationHandlers: CoreEventHandler[],
            billingDb: BillingDbClient,
            billingHandlers: BillingEventHandler[],
            queues: QueueRegistry,
          ): DomainRuntime[] => [
            {
              domain: 'core',
              relay: new OutboxRelay(relayOptions('core', coreDb, queues)),
              consumers: [
                new DomainEventConsumer('core', DOMAIN_EVENT_QUEUES.core, coreDb, coreHandlers, logger),
                new DomainEventConsumer(
                  'core',
                  NOTIFICATIONS_QUEUE,
                  coreDb,
                  notificationHandlers,
                  logger,
                  config.NOTIFICATION_CONSUMER_CONCURRENCY,
                ),
              ],
            },
            {
              domain: 'billing',
              relay: new OutboxRelay(relayOptions('billing', billingDb, queues)),
              consumers: [
                new DomainEventConsumer('billing', DOMAIN_EVENT_QUEUES.billing, billingDb, billingHandlers, logger),
              ],
            },
          ],
        },
        QueueWorkersService,
      ],
      exports: [QueueWorkersService, QueueRegistry, DOMAIN_RUNTIMES],
    };
  }
}
