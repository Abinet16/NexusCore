/**
 * CoreDomainModule — the core domain as a library for the worker (ARCHITECTURE §5.3, §9; ADR-0012).
 *
 * Exposes the `core` Prisma client (role `nexus_core`, schema `core`) and the core domain's
 * integration-event handlers (run by the worker on `events.core`). No HTTP controllers.
 * Business handlers are added by their owning modules (P3+); P2-9 ships none.
 */
import {
  type DynamicModule,
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { type Prisma, PrismaClient } from '@nexuscore/db-core';
import type { HealthIndicator, IntegrationEventHandler } from '@nexuscore/service-kit';

export const CORE_DB = Symbol.for('nexuscore.core-domain.db');
export const CORE_EVENT_HANDLERS = Symbol.for('nexuscore.core-domain.event-handlers');

export type CoreDbClient = PrismaClient;
export type CoreDbTransaction = Prisma.TransactionClient;
export type CoreEventHandler = IntegrationEventHandler<CoreDbTransaction>;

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
export class CoreDomainDbHealthIndicator implements HealthIndicator {
  readonly name = 'coreDb';
  constructor(@Inject(CORE_DB) private readonly db: CoreDbClient) {}

  check(): Promise<void> {
    return verifyCoreDatabase(this.db);
  }
}

/** Core-domain event handlers (consumer name → effect). Empty until P3 modules contribute handlers. */
export const coreEventHandlers: readonly CoreEventHandler[] = [];

export interface CoreDomainOptions {
  /** `CORE_DATABASE_URL` (role `nexus_core`, `?schema=core`). */
  databaseUrl: string;
  /** Additional handlers (tests, feature flags); appended to {@link coreEventHandlers}. */
  extraEventHandlers?: readonly CoreEventHandler[];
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
          useFactory: () => new PrismaClient({ datasourceUrl: options.databaseUrl, log: ['warn', 'error'] }),
        },
        { provide: CORE_EVENT_HANDLERS, useValue: [...coreEventHandlers, ...(options.extraEventHandlers ?? [])] },
        CoreDbLifecycle,
        CoreDomainDbHealthIndicator,
      ],
      exports: [CORE_DB, CORE_EVENT_HANDLERS, CoreDomainDbHealthIndicator],
    };
  }
}
