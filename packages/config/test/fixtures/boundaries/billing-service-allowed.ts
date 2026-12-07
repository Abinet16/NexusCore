// FIXTURE — allowed imports for billing-service. Must PASS lint.
import { CORE_FEATURES } from '@nexuscore/contracts';
import { PrismaClient } from '@nexuscore/db-billing';

export const client = new PrismaClient();
export const members = CORE_FEATURES.LIMIT_MEMBERS;
