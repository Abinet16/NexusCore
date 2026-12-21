import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Res } from '@nestjs/common';
import { type ModuleContext, CurrentModuleContext } from '@nexuscore/plugin-sdk/server';
import { RawResponse, RequirePermissions } from '@nexuscore/service-kit';

import { RA_PERMISSIONS } from '../../shared/constants.js';
import type { OverviewView, SavedReportView } from '../../shared/types.js';
import { ReportsService } from '../application/reports.service.js';
import { CreateReportDto, ExportQueryDto, OverviewQueryDto } from '../dto/index.js';
import { ResourceUuidPipe } from './uuid.pipe.js';

/** The slice of the Express response used here (modules do not depend on express types). */
interface CsvResponse {
  status(code: number): CsvResponse;
  set(headers: Record<string, string>): CsvResponse;
  send(body: string): unknown;
}

const sendCsv = (res: CsvResponse, file: { filename: string; csv: string }) => {
  res.status(200).set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${file.filename}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(file.csv);
};

/** `/api/v1/orgs/:orgId/m/reporting-analytics/**` — mounted by the module host (RouterModule). */
@Controller()
export class ReportingController {
  constructor(@Inject(ReportsService) private readonly reports: ReportsService) {}

  @Get('overview')
  @RequirePermissions(RA_PERMISSIONS.DASHBOARDS_READ)
  overview(@CurrentModuleContext() ctx: ModuleContext, @Query() query: OverviewQueryDto): Promise<OverviewView> {
    return this.reports.overview(ctx, query.days);
  }

  @Get('reports')
  @RequirePermissions(RA_PERMISSIONS.DASHBOARDS_READ)
  list(@CurrentModuleContext() ctx: ModuleContext): Promise<SavedReportView[]> {
    return this.reports.listReports(ctx);
  }

  @Post('reports')
  @HttpCode(201)
  @RequirePermissions(RA_PERMISSIONS.DASHBOARDS_MANAGE)
  create(@CurrentModuleContext() ctx: ModuleContext, @Body() body: CreateReportDto): Promise<SavedReportView> {
    return this.reports.createReport(ctx, body);
  }

  @Delete('reports/:reportId')
  @HttpCode(204)
  @RequirePermissions(RA_PERMISSIONS.DASHBOARDS_MANAGE)
  async remove(
    @CurrentModuleContext() ctx: ModuleContext,
    @Param('reportId', ResourceUuidPipe) reportId: string,
  ): Promise<void> {
    await this.reports.deleteReport(ctx, reportId);
  }

  @Get('reports/:reportId/export')
  @RawResponse()
  @RequirePermissions(RA_PERMISSIONS.EXPORTS_CREATE)
  async exportSaved(
    @CurrentModuleContext() ctx: ModuleContext,
    @Param('reportId', ResourceUuidPipe) reportId: string,
    @Res() res: CsvResponse,
  ): Promise<void> {
    sendCsv(res, await this.reports.exportSaved(ctx, reportId));
  }

  @Get('export')
  @RawResponse()
  @RequirePermissions(RA_PERMISSIONS.EXPORTS_CREATE)
  async exportCsv(
    @CurrentModuleContext() ctx: ModuleContext,
    @Query() query: ExportQueryDto,
    @Res() res: CsvResponse,
  ): Promise<void> {
    sendCsv(res, await this.reports.exportCsv(ctx, query.kind, query.days));
  }
}
