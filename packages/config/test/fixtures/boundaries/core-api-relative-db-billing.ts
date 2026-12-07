// FIXTURE — relative path into db-billing from core-api. Must FAIL lint.
import { PrismaClient } from '../../../../db-billing/src/index.js';

export const client = new PrismaClient();
