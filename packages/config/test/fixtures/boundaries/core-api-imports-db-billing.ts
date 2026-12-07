// FIXTURE — intentionally violates the core-api ⟂ db-billing boundary. Must FAIL lint.
import { PrismaClient } from '@nexuscore/db-billing';

export const client = new PrismaClient();
