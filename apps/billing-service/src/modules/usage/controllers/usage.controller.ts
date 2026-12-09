/** Usage read routes (API-CONTRACTS §6.12) under `/api/v1/orgs/:orgId/billing/usage`. Recording is internal. */
import { Controller, Get, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import {
  type UsageRecordView,
  usageQuerySchema,
  usageRecordsQuerySchema,
  type UsageSummary,
} from '@nexuscore/contracts';
import {
  AllowSuspendedOrg,
  createZodDto,
  paginated,
  type PaginatedResult,
  RequirePermissions,
} from '@nexuscore/service-kit';

import { CurrentTenant } from '../../principal/platform-roles.decorator.js';
import type { BillingTenant } from '../../principal/principal.types.js';
import { UsageService } from '../application/usage.service.js';

class UsageQueryDto extends createZodDto(usageQuerySchema) {}
class UsageRecordsQueryDto extends createZodDto(usageRecordsQuerySchema) {}

@ApiTags('billing')
@ApiCookieAuth()
@AllowSuspendedOrg()
@Controller('orgs/:orgId/billing/usage')
export class UsageController {
  constructor(private readonly usage: UsageService) {}

  @Get()
  @RequirePermissions('billing.read')
  summary(@CurrentTenant() t: BillingTenant, @Query() q: UsageQueryDto): Promise<UsageSummary[]> {
    return this.usage.summary(t.organizationId, {
      ...(q.featureKey ? { featureKey: q.featureKey } : {}),
      ...(q.periodStart ? { periodStart: q.periodStart } : {}),
    });
  }

  @Get('records')
  @RequirePermissions('billing.read')
  async records(
    @CurrentTenant() t: BillingTenant,
    @Query() q: UsageRecordsQueryDto,
  ): Promise<PaginatedResult<UsageRecordView>> {
    const page = await this.usage.records(t.organizationId, {
      limit: q.limit,
      ...(q.featureKey ? { featureKey: q.featureKey } : {}),
      ...(q.cursor ? { cursor: q.cursor } : {}),
    });
    return paginated(page.items, { type: 'cursor', limit: q.limit, nextCursor: page.nextCursor });
  }
}
