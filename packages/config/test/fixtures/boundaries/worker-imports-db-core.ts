// FIXTURE — worker must use @nexuscore/core-api/domain, not the Prisma package directly. Must FAIL lint.
import { PrismaClient } from '@nexuscore/db-core';

export const client = new PrismaClient();
