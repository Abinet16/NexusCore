import {
  adminListAuditLogsQuerySchema,
  createAuditExportRequestSchema,
  listAuditLogsQuerySchema,
} from '@nexuscore/contracts';
import { createZodDto } from '@nexuscore/service-kit';

export class ListAuditLogsQueryDto extends createZodDto(listAuditLogsQuerySchema) {}
export class AdminListAuditLogsQueryDto extends createZodDto(adminListAuditLogsQuerySchema) {}
export class CreateAuditExportDto extends createZodDto(createAuditExportRequestSchema) {}
