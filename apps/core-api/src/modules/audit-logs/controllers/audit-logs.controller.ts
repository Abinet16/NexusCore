import { Body, Controller, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuditExportView, AuditLogEntry } from '@nexuscore/contracts';
import { type PaginatedResult, RawResponse, RequireFeature } from '@nexuscore/service-kit';
import type { Response } from 'express';

import { ResourceIdPipe } from '../../../common/resource-id.pipe.js';
import type { AuthPrincipal, RequestTenant } from '../../auth/auth.types.js';
import { CurrentPrincipal, CurrentTenant, PlatformRoles } from '../../auth/decorators.js';
import { RequirePermissions } from '../../authorization/decorators.js';
import { AuditExportService } from '../application/audit-export.service.js';
import { AuditQueryService } from '../application/audit-query.service.js';
import { AdminListAuditLogsQueryDto, CreateAuditExportDto, ListAuditLogsQueryDto } from '../dto/audit-logs.dto.js';

/** API-CONTRACTS §6.13. Exports are declared before `:id` (distinct segments, kept first for readability). */
@ApiTags('audit-logs')
@ApiCookieAuth()
@Controller('orgs/:orgId/audit-logs')
export class AuditLogsController {
  constructor(
    private readonly query: AuditQueryService,
    private readonly exports: AuditExportService,
  ) {}

  @Get()
  @RequirePermissions('audit.read')
  @ApiOperation({
    summary: 'List audit entries [cursor] (?action=&actorUserId=&resourceType=&resourceId=&outcome=&from=&to=)',
  })
  list(
    @CurrentTenant() tenant: RequestTenant,
    @Query() q: ListAuditLogsQueryDto,
  ): Promise<PaginatedResult<AuditLogEntry>> {
    return this.query.list(tenant, q);
  }

  @Post(['exports', 'export'])
  @HttpCode(202)
  @RequirePermissions('audit.read')
  @RequireFeature('flag.audit_export')
  @ApiOperation({ summary: 'Request a CSV export of the filtered audit log (202; poll the export, then download)' })
  requestExport(@CurrentTenant() tenant: RequestTenant, @Body() body: CreateAuditExportDto): Promise<AuditExportView> {
    return this.exports.request(tenant, body);
  }

  @Get('exports/:exportId')
  @RequirePermissions('audit.read')
  getExport(
    @CurrentTenant() tenant: RequestTenant,
    @Param('exportId', ResourceIdPipe) exportId: string,
  ): Promise<AuditExportView> {
    return this.exports.get(tenant, exportId);
  }

  @Get('exports/:exportId/download')
  @RawResponse()
  @RequirePermissions('audit.read')
  async download(
    @CurrentTenant() tenant: RequestTenant,
    @Param('exportId', ResourceIdPipe) exportId: string,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.exports.openDownload(tenant, exportId);
    res.status(200).set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Length': String(file.size),
      'Content-Disposition': `attachment; filename="${file.filename}"`,
      'Cache-Control': 'private, no-store',
    });
    file.stream.pipe(res);
  }

  @Get(':id')
  @RequirePermissions('audit.read')
  get(@CurrentTenant() tenant: RequestTenant, @Param('id', ResourceIdPipe) id: string): Promise<AuditLogEntry> {
    return this.query.get(tenant, id);
  }
}

/** Platform-wide audit (API-CONTRACTS §6.16): support and admin, read-only, each call audited. */
@ApiTags('admin')
@ApiCookieAuth()
@PlatformRoles('PLATFORM_SUPPORT', 'PLATFORM_ADMIN')
@Controller('admin/audit-logs')
export class AdminAuditLogsController {
  constructor(private readonly query: AuditQueryService) {}

  @Get()
  @ApiOperation({ summary: 'Platform-wide audit entries [cursor] (?organizationId= plus the org filters)' })
  list(
    @CurrentPrincipal() actor: AuthPrincipal,
    @Query() q: AdminListAuditLogsQueryDto,
  ): Promise<PaginatedResult<AuditLogEntry>> {
    return this.query.adminList(actor, q);
  }
}
