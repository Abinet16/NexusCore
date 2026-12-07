import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@nexuscore/db-billing';
import { type HealthIndicator, InjectConfig } from '@nexuscore/service-kit';

import type { BillingServiceConfig } from '../config/billing-service.config.js';
import { verifyBillingDatabase } from '../domain/billing-domain.module.js';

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

  check(): Promise<void> {
    return verifyBillingDatabase(this.prisma);
  }
}
