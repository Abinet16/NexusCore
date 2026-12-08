import { Global, Module } from '@nestjs/common';

import { CoreDbHealthIndicator, PrismaService } from './prisma.service.js';
import { TransactionHost } from './transaction-host.js';

@Global()
@Module({
  providers: [PrismaService, CoreDbHealthIndicator, TransactionHost],
  exports: [PrismaService, CoreDbHealthIndicator, TransactionHost],
})
export class DatabaseModule {}
