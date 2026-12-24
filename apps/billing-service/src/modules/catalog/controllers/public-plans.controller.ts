import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { listPlansQuerySchema, type PublicPlan } from '@nexuscore/contracts';
import { createZodDto, FixedWindowRateLimiter, InjectConfig, Public } from '@nexuscore/service-kit';
import type { Request } from 'express';

import type { BillingServiceConfig } from '../../../config/billing-service.config.js';
import { CatalogService } from '../application/catalog.service.js';

class ListPlansQueryDto extends createZodDto(listPlansQuerySchema) {}

/** GET /api/v1/public/plans (API-CONTRACTS §6.1) — public, active plans with active prices. */
@Public()
@ApiTags('plans')
@Controller('public/plans')
export class PublicPlansController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly limiter: FixedWindowRateLimiter,
    @InjectConfig() private readonly config: BillingServiceConfig,
  ) {}

  @Get()
  async list(@Query() q: ListPlansQueryDto, @Req() req: Request): Promise<PublicPlan[]> {
    await this.limiter.consume('public-plans', req.ip ?? 'unknown', this.config.PUBLIC_PLANS_RATE_LIMIT);
    return this.catalog.publicPlans(q.currency);
  }
}
