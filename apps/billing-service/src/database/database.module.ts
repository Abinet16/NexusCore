import { Global, Module } from '@nestjs/common';

import { BILLING_DB } from '../domain/tokens.js';
import { BillingDbHealthIndicator, PrismaService } from './prisma.service.js';

@Global()
@Module({
  providers: [PrismaService, BillingDbHealthIndicator, { provide: BILLING_DB, useExisting: PrismaService }],
  exports: [PrismaService, BillingDbHealthIndicator, BILLING_DB],
})
export class DatabaseModule {}
