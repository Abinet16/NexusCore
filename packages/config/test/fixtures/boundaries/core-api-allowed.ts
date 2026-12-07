// FIXTURE — allowed imports for core-api. Must PASS lint.
import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import { PrismaClient } from '@nexuscore/db-core';

export const client = new PrismaClient();
export const read = CORE_PERMISSIONS.ORGANIZATION_READ;
