import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@nexuscore/db-core';
import { type HealthIndicator, InjectConfig } from '@nexuscore/service-kit';

import type { CoreApiConfig } from '../config/core-api.config.js';

/**
 * Prisma client for the `core` schema only (role `nexus_core`, ADR-0013). core-api never imports
 * @nexuscore/db-billing (boundary lint). Tenant-scoped extension arrives with P3-6.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(@InjectConfig() config: CoreApiConfig) {
    super({ datasourceUrl: config.CORE_DATABASE_URL, log: ['warn', 'error'] });
  }

  async onModuleInit(): Promise<void> {
    // Connect eagerly but do not crash: readiness reports the database as down until it is reachable.
    await this.$connect().catch(() => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

/** Readiness: the connection works, lands in schema `core`, and the role can read its own tables. */
@Injectable()
export class CoreDbHealthIndicator implements HealthIndicator {
  readonly name = 'db';
  constructor(private readonly prisma: PrismaService) {}

  async check(): Promise<void> {
    const [row] = await this.prisma.$queryRaw<{ schema: string }[]>`SELECT current_schema() AS schema`;
    if (row?.schema !== 'core') throw new Error(`connected to schema "${row?.schema}", expected "core"`);
    await this.prisma.$queryRaw`SELECT 1 FROM outbox_events LIMIT 1`;
  }
}
