import { Global, Module } from '@nestjs/common';

import { BillingDbHealthIndicator, PrismaService } from './prisma.service.js';

@Global()
@Module({
  providers: [PrismaService, BillingDbHealthIndicator],
  exports: [PrismaService, BillingDbHealthIndicator],
})
export class DatabaseModule {}
