import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@nexuscore/db-core';
import { type HealthIndicator, InjectConfig } from '@nexuscore/service-kit';

import type { CoreApiConfig } from '../config/core-api.config.js';
import { verifyCoreDatabase } from '../domain/core-domain.module.js';

/**
 * Prisma client for the `core` schema only (role `nexus_core`, ADR-0013). core-api never imports
 * @nexuscore/db-billing (boundary lint). Tenant-scoped extension arrives with P3-6.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(@InjectConfig() config: CoreApiConfig) {
    // Query errors are thrown to the caller and logged once by the exception filter (structured), not by Prisma.
    super({ datasourceUrl: config.CORE_DATABASE_URL, log: ['warn'] });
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

  check(): Promise<void> {
    return verifyCoreDatabase(this.prisma);
  }
}
