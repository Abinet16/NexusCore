import { Module } from '@nestjs/common';

import { ReportsService } from './application/reports.service.js';
import { ReportingController } from './controllers/reporting.controller.js';
import { ReportsRepository } from './infrastructure/reports.repository.js';

/** Nest module of Reporting & Analytics. SDK tokens (PLUGIN_*) come from core's global ModuleHostModule. */
@Module({ controllers: [ReportingController], providers: [ReportsRepository, ReportsService] })
export class ReportingModule {}
