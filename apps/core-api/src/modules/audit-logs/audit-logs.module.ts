import { Global, Module } from '@nestjs/common';

import { AuditService } from './application/audit.service.js';
import { AuditLogRepository } from './infrastructure/audit-log.repository.js';

/** AuditLogsModule core (P3-3). Query API and export arrive with P7-1. */
@Global()
@Module({
  providers: [AuditService, AuditLogRepository],
  exports: [AuditService],
})
export class AuditLogsModule {}
