import { Global, Module } from '@nestjs/common';

import { CoreDbHealthIndicator, PrismaService } from './prisma.service.js';

@Global()
@Module({
  providers: [PrismaService, CoreDbHealthIndicator],
  exports: [PrismaService, CoreDbHealthIndicator],
})
export class DatabaseModule {}
