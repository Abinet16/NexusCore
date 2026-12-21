/**
 * CoreDomainModule — the core domain as a library for the worker (ARCHITECTURE §5.3, §9; ADR-0012).
 *
 * Exposes the `core` Prisma client (role `nexus_core`, schema `core`) and the core domain's
 * integration-event handlers, run by the worker:
 *   * `events.core`          — core consumers: `authorization.publish-version` (P4; entitlements mirror,
 *                              audit ingest… follow),
 *   * `tenancy` jobs         — `invitation.expire-scan` (expirePendingInvitations, P4-5),
 *   * `events.notifications` — `notification.deliver-email` (P3-2) through the SMTP Mailer adapter.
 * No HTTP controllers.
 */
import {
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '@nexuscore/db-core';
import { type HealthIndicator, REDIS_CLIENT, type Redis } from '@nexuscore/service-kit';

import { createCoreSystemClient } from '../database/tenant-client.js';
import { createDeliverEmailHandler } from '../modules/notifications/events/deliver-email.handler.js';
import type { Mailer } from '../modules/notifications/domain/mailer.js';
import { SmtpMailer } from '../modules/notifications/infrastructure/smtp-mailer.adapter.js';
import { moduleEntitlementLossHandler } from './module-entitlement-loss.handler.js';
import { createAuthzVersionSyncHandler } from './authz-version-sync.handler.js';
import { auditIngestHandler, entitlementsMirrorHandler } from './billing-events.handlers.js';
import { createNotificationIngestHandler } from '../modules/notifications/events/notification-ingest.handler.js';
import type { CoreEventHandler } from './core-event-handler.js';

export type { CoreDbTransaction, CoreEventHandler } from './core-event-handler.js';

export const CORE_DB = Symbol.for('nexuscore.core-domain.db');
export const CORE_EVENT_HANDLERS = Symbol.for('nexuscore.core-domain.event-handlers');
/** Handlers of the `events.notifications` queue (core DB role). */
export const CORE_NOTIFICATION_HANDLERS = Symbol.for('nexuscore.core-domain.notification-handlers');
export const CORE_MAILER = Symbol.for('nexuscore.core-domain.mailer');

export type CoreDbClient = PrismaClient;

/** Readiness probe: the connection lands in schema `core` and the role can read its own tables. */
export async function verifyCoreDatabase(client: Pick<PrismaClient, '$queryRaw'>): Promise<void> {
  const [row] = await client.$queryRaw<{ schema: string }[]>`SELECT current_schema() AS schema`;
  if (row?.schema !== 'core') throw new Error(`connected to schema "${row?.schema}", expected "core"`);
  await client.$queryRaw`SELECT 1 FROM outbox_events LIMIT 1`;
}

@Injectable()
class CoreDbLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(@Inject(CORE_DB) private readonly db: CoreDbClient) {}

  async onModuleInit(): Promise<void> {
    // Do not crash on boot: readiness reports the database as down until it is reachable.
    await this.db.$connect().catch(() => undefined);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.db.$disconnect();
  }
}

@Injectable()
class MailerLifecycle implements OnApplicationShutdown {
  constructor(@Inject(CORE_MAILER) private readonly mailer: Mailer) {}

  async onApplicationShutdown(): Promise<void> {
    await this.mailer.close();
  }
}

@Injectable()
export class CoreDomainDbHealthIndicator implements HealthIndicator {
  readonly name = 'coreDb';
  constructor(@Inject(CORE_DB) private readonly db: CoreDbClient) {}

  check(): Promise<void> {
    return verifyCoreDatabase(this.db);
  }
}

/** Core-domain event handlers on `events.core` (consumer name → effect); Redis-backed ones need a client. */
export const coreEventHandlers = (redis: Redis | null, appUrl?: string): readonly CoreEventHandler[] => {
  const base = [
    entitlementsMirrorHandler,
    moduleEntitlementLossHandler,
    auditIngestHandler,
    createNotificationIngestHandler(appUrl ? { appUrl } : {}),
  ];
  return redis ? [createAuthzVersionSyncHandler(redis), ...base] : base;
};

/** Handlers on `events.notifications`, built around the configured Mailer. */
export const coreNotificationHandlers = (mailer: Mailer, db: CoreDbClient): readonly CoreEventHandler[] => [
  createDeliverEmailHandler(mailer, db),
];

export interface CoreDomainOptions {
  /** `CORE_DATABASE_URL` (role `nexus_core`, `?schema=core`). */
  databaseUrl: string;
  /** Outgoing email (SMTP adapter of the Mailer port). */
  mail: { smtpUrl: string; from: string };
  /** Additional handlers (tests, feature flags); appended to {@link coreEventHandlers}. */
  extraEventHandlers?: readonly CoreEventHandler[];
  /** Public web origin used for links in notification emails (`APP_URL`). */
  appUrl?: string;
  /** Replaces the SMTP adapter (tests). */
  mailer?: Mailer;
}

@Module({})
export class CoreDomainModule {
  static forRoot(options: CoreDomainOptions): DynamicModule {
    return {
      module: CoreDomainModule,
      global: true,
      providers: [
        {
          provide: CORE_DB,
          // SYSTEM client: the domain client serves the worker (outbox relay, scans, event handlers, jobs), which
          // cross tenants by design — RLS bypass for tenant-owned tables (MULTI-TENANCY §8.3).
          useFactory: () =>
            createCoreSystemClient(new PrismaClient({ datasourceUrl: options.databaseUrl, log: ['warn', 'error'] })),
        },
        {
          provide: CORE_EVENT_HANDLERS,
          inject: [{ token: REDIS_CLIENT, optional: true }],
          useFactory: (redis?: Redis) => [
            ...coreEventHandlers(redis ?? null, options.appUrl),
            ...(options.extraEventHandlers ?? []),
          ],
        },
        {
          provide: CORE_MAILER,
          useFactory: (): Mailer =>
            options.mailer ?? new SmtpMailer({ url: options.mail.smtpUrl, from: options.mail.from }),
        },
        { provide: CORE_NOTIFICATION_HANDLERS, inject: [CORE_MAILER, CORE_DB], useFactory: coreNotificationHandlers },
        CoreDbLifecycle,
        MailerLifecycle,
        CoreDomainDbHealthIndicator,
      ],
      exports: [CORE_DB, CORE_EVENT_HANDLERS, CORE_NOTIFICATION_HANDLERS, CORE_MAILER, CoreDomainDbHealthIndicator],
    };
  }
}
