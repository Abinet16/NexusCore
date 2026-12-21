import { createZodDto } from '@nexuscore/service-kit';

import { createReportSchema, exportQuerySchema, overviewQuerySchema } from './schemas.js';

export class OverviewQueryDto extends createZodDto(overviewQuerySchema) {}
export class ExportQueryDto extends createZodDto(exportQuerySchema) {}
export class CreateReportDto extends createZodDto(createReportSchema) {}
