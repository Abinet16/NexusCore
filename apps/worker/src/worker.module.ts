import { type DynamicModule, Module } from '@nestjs/common';
import {
  AccountProvisioningService,
  BILLING_DB,
  BILLING_LIFECYCLE_JOBS,
  RENEWAL_JOBS,
  RenewalsService,
  SubscriptionLifecycleService,
  UsageFlushService,
  USAGE_FLUSH_JOB,
  BILLING_EVENT_HANDLERS,
  type BillingDbClient,
  BillingDomainDbHealthIndicator,
  type BillingEventHandler,
  BillingDomainModule,
} from '@nexuscore/billing-service/domain';
import {
  AUDIT_EXPORT_SCAN_JOB,
  AUDIT_RETENTION_SCAN_JOB,
  CORE_DB,
  CORE_EVENT_HANDLERS,
  CORE_NOTIFICATION_HANDLERS,
  type CoreDbClient,
  CoreDomainDbHealthIndicator,
  type CoreEventHandler,
  CoreDomainModule,
  expirePendingInvitations,
  INVITATION_EXPIRE_SCAN_JOB,
  processPendingAuditExports,
  purgeExpiredAuditLogs,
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
import {
  DOMAIN_RUNTIMES,
  type DomainRuntime,
  QueueWorkersService,
  SCHEDULED_JOBS,
} from './queues/queue-workers.service.js';
import { provisioningScan } from './jobs/provisioning-scan.js';
import {
  BILLING_LIFECYCLE_QUEUE,
  DOMAIN_EVENT_QUEUES,
  NOTIFICATIONS_QUEUE,
  type ScheduledJob,
  TENANCY_QUEUE,
} from './queues/queues.js';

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
          appUrl: config.APP_URL,
          ...(options.mailer ? { mailer: options.mailer } : {}),
          ...(options.extraHandlers?.core ? { extraEventHandlers: options.extraHandlers.core } : {}),
        }),
        BillingDomainModule.forRoot({
          databaseUrl: config.BILLING_DATABASE_URL,
          invoicePdfDir: config.INVOICE_PDF_DIR,
          paymentProviders: config,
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
        {
          provide: SCHEDULED_JOBS,
          inject: [
            CORE_DB,
            SubscriptionLifecycleService,
            AccountProvisioningService,
            UsageFlushService,
            RenewalsService,
          ],
          useFactory: (
            coreDb: CoreDbClient,
            lifecycle: SubscriptionLifecycleService,
            provisioning: AccountProvisioningService,
            usageFlush: UsageFlushService,
            renewals: RenewalsService,
          ): ScheduledJob[] => [
            ...[
              [BILLING_LIFECYCLE_JOBS.TRIAL_EXPIRY_SCAN, () => lifecycle.trialExpiryScan()],
              [BILLING_LIFECYCLE_JOBS.PERIOD_END_SCAN, () => lifecycle.periodEndScan()],
              [BILLING_LIFECYCLE_JOBS.GRACE_SCAN, () => lifecycle.graceScan()],
              [BILLING_LIFECYCLE_JOBS.SUSPENSION_SCAN, () => lifecycle.suspensionScan()],
              [BILLING_LIFECYCLE_JOBS.OVERRIDE_EXPIRY_SCAN, () => lifecycle.overrideExpiryScan()],
            ].map(([name, run]): ScheduledJob => ({
              queue: BILLING_LIFECYCLE_QUEUE,
              name: name as string,
              everyMs: config.BILLING_LIFECYCLE_SCAN_INTERVAL_MS,
              run: run as () => Promise<unknown>,
            })),
            {
              queue: BILLING_LIFECYCLE_QUEUE,
              name: RENEWAL_JOBS.RENEWAL_SCAN,
              everyMs: config.BILLING_RENEWAL_SCAN_INTERVAL_MS,
              run: () =>
                renewals.renewalScan(new Date(), {
                  leadHours: config.BILLING_RENEWAL_LEAD_HOURS,
                  batchSize: config.BILLING_SCAN_BATCH_SIZE,
                }),
            },
            {
              queue: BILLING_LIFECYCLE_QUEUE,
              name: RENEWAL_JOBS.COLLECT_SCAN,
              everyMs: config.BILLING_COLLECT_SCAN_INTERVAL_MS,
              run: () => renewals.collectScan(new Date(), { batchSize: config.BILLING_SCAN_BATCH_SIZE }),
            },
            {
              queue: BILLING_LIFECYCLE_QUEUE,
              name: RENEWAL_JOBS.RECONCILE_SCAN,
              everyMs: config.BILLING_RECONCILE_SCAN_INTERVAL_MS,
              run: () =>
                renewals.reconcileScan(new Date(), {
                  minAgeMinutes: config.BILLING_RECONCILE_MIN_AGE_MINUTES,
                  batchSize: config.BILLING_SCAN_BATCH_SIZE,
                }),
            },
            {
              queue: BILLING_LIFECYCLE_QUEUE,
              name: USAGE_FLUSH_JOB,
              everyMs: config.BILLING_USAGE_FLUSH_INTERVAL_MS,
              run: () => usageFlush.flush(),
            },
            {
              queue: BILLING_LIFECYCLE_QUEUE,
              name: BILLING_LIFECYCLE_JOBS.PROVISIONING_SCAN,
              everyMs: config.BILLING_PROVISIONING_SCAN_INTERVAL_MS,
              run: () => provisioningScan(coreDb, provisioning, logger),
            },
            {
              queue: TENANCY_QUEUE,
              name: AUDIT_EXPORT_SCAN_JOB,
              everyMs: config.AUDIT_EXPORT_SCAN_INTERVAL_MS,
              run: () =>
                processPendingAuditExports(coreDb, {
                  dir: config.AUDIT_EXPORT_DIR,
                  maxRows: config.AUDIT_EXPORT_MAX_ROWS,
                }),
            },
            {
              queue: TENANCY_QUEUE,
              name: AUDIT_RETENTION_SCAN_JOB,
              everyMs: config.AUDIT_RETENTION_SCAN_INTERVAL_MS,
              run: async () => {
                const result = await purgeExpiredAuditLogs(coreDb, {
                  retentionDays: config.AUDIT_RETENTION_DAYS,
                  batchSize: config.AUDIT_RETENTION_BATCH_SIZE,
                });
                if (result.deleted > 0) logger.info(result, 'expired audit logs purged');
                return result;
              },
            },
            {
              queue: TENANCY_QUEUE,
              name: INVITATION_EXPIRE_SCAN_JOB,
              everyMs: config.INVITATION_EXPIRY_SCAN_INTERVAL_MS,
              run: async () => {
                const expired = await expirePendingInvitations(coreDb);
                if (expired > 0) logger.info({ expired }, 'invitations expired');
                return { expired };
              },
            },
          ],
        },
        QueueWorkersService,
      ],
      exports: [QueueWorkersService, QueueRegistry, DOMAIN_RUNTIMES],
    };
  }
}
