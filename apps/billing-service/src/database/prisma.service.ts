import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@nexuscore/db-billing';
import { type HealthIndicator, InjectConfig } from '@nexuscore/service-kit';

import type { BillingServiceConfig } from '../config/billing-service.config.js';

/**
 * Prisma client for the `billing` schema only (role `nexus_billing`, ADR-0013). billing-service never
 * imports @nexuscore/db-core (boundary lint). Tenant-scoped extension arrives with P3-6.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(@InjectConfig() config: BillingServiceConfig) {
    super({ datasourceUrl: config.BILLING_DATABASE_URL, log: ['warn', 'error'] });
  }

  async onModuleInit(): Promise<void> {
    // Connect eagerly but do not crash: readiness reports the database as down until it is reachable.
    await this.$connect().catch(() => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}

/** Readiness: the connection works, lands in schema `billing`, and the role can read its own tables. */
@Injectable()
export class BillingDbHealthIndicator implements HealthIndicator {
  readonly name = 'db';
  constructor(private readonly prisma: PrismaService) {}

  async check(): Promise<void> {
    const [row] = await this.prisma.$queryRaw<{ schema: string }[]>`SELECT current_schema() AS schema`;
    if (row?.schema !== 'billing') throw new Error(`connected to schema "${row?.schema}", expected "billing"`);
    await this.prisma.$queryRaw`SELECT 1 FROM outbox_events LIMIT 1`;
  }
}
