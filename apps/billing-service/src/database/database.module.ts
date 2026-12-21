import { Global, Module } from '@nestjs/common';

import { BILLING_DB } from '../domain/tokens.js';
import { createBillingSystemClient } from './tenant-client.js';
import { BillingDbHealthIndicator, PrismaService } from './prisma.service.js';

@Global()
@Module({
  providers: [
    PrismaService,
    BillingDbHealthIndicator,
    // BILLING_DB is the SYSTEM client (RLS bypass, MULTI-TENANCY §8.3); tenant-bound code uses createTenantClient.
    {
      provide: BILLING_DB,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => createBillingSystemClient(prisma),
    },
  ],
  exports: [PrismaService, BillingDbHealthIndicator, BILLING_DB],
})
export class DatabaseModule {}
