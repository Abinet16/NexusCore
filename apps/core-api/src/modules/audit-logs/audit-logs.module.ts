import { Global, Module } from '@nestjs/common';

import { AuditExportService } from './application/audit-export.service.js';
import { AuditQueryService } from './application/audit-query.service.js';
import { AuditService } from './application/audit.service.js';
import { AdminAuditLogsController, AuditLogsController } from './controllers/audit-logs.controller.js';
import { AuditExportRepository } from './infrastructure/audit-export.repository.js';
import { AuditLogRepository } from './infrastructure/audit-log.repository.js';

/** AuditLogsModule: AuditService (P3-3), query API, export requests and platform-wide read (P7-1). */
@Global()
@Module({
  controllers: [AuditLogsController, AdminAuditLogsController],
  providers: [AuditService, AuditLogRepository, AuditExportRepository, AuditQueryService, AuditExportService],
  exports: [AuditService],
})
export class AuditLogsModule {}
