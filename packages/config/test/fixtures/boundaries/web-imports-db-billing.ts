// FIXTURE — intentionally violates the web ⟂ db-* boundary. Must FAIL lint.
import type { Prisma } from '@nexuscore/db-billing';

export type Tx = Prisma.TransactionClient;
