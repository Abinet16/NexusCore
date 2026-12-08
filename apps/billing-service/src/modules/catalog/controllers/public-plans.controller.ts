import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { listPlansQuerySchema, type PublicPlan } from '@nexuscore/contracts';
import { createZodDto, Public } from '@nexuscore/service-kit';

import { CatalogService } from '../application/catalog.service.js';

class ListPlansQueryDto extends createZodDto(listPlansQuerySchema) {}

/** GET /api/v1/public/plans (API-CONTRACTS §6.1) — public, active plans with active prices. */
@Public()
@ApiTags('plans')
@Controller('public/plans')
export class PublicPlansController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  list(@Query() q: ListPlansQueryDto): Promise<PublicPlan[]> {
    return this.catalog.publicPlans(q.currency);
  }
}
