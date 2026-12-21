import { PrismaClient } from '@nexuscore/db-core';
import { AuditService } from '../../../../apps/core-api/src/modules/audit-logs/application/audit.service';

export const x = [PrismaClient, AuditService];
