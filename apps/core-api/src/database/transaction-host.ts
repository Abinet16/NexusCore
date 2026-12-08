import { Injectable } from '@nestjs/common';
import type { Prisma } from '@nexuscore/db-core';

import { PrismaService } from './prisma.service.js';

/** A `core` transaction client; repositories accept it so one use case spans several repositories. */
export type CoreTx = Prisma.TransactionClient;

/**
 * Interactive transactions for application services (MULTI-TENANCY §4.2): services never touch Prisma
 * directly (lint rule), they run a unit of work here and pass `tx` to repositories, the audit service and
 * the outbox writer.
 */
@Injectable()
export class TransactionHost {
  constructor(private readonly prisma: PrismaService) {}

  run<R>(fn: (tx: CoreTx) => Promise<R>, options?: { timeout?: number; maxWait?: number }): Promise<R> {
    return this.prisma.$transaction(fn, options);
  }
}
