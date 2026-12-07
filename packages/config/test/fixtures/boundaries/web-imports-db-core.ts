// FIXTURE — intentionally violates the web ⟂ db-* boundary. Must FAIL lint.
import { PrismaClient } from '@nexuscore/db-core';

export const client = new PrismaClient();
