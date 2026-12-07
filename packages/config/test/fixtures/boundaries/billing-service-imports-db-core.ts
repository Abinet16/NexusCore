// FIXTURE — intentionally violates the billing-service ⟂ db-core boundary. Must FAIL lint.
import { PrismaClient } from '@nexuscore/db-core';

export const client = new PrismaClient();
