import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public, ServiceTokenGuard } from '@nexuscore/service-kit';

import { type AuthzCacheStats, PermissionSetCache } from '../modules/authorization/application/permission-set.cache.js';

/**
 * GET /internal/v1/stats/authz-cache on the internal listener (:4100): in-process hit/miss counters of the
 * compiled-permission-set cache (AUTHORIZATION §7), for load tests and operators (docs/PERFORMANCE.md).
 * Like `ping`, any permitted caller with a valid service token may read it; it exposes counts only.
 */
@Public()
@ApiExcludeController()
@UseGuards(ServiceTokenGuard)
@Controller('internal/v1/stats')
export class InternalStatsController {
  constructor(private readonly cache: PermissionSetCache) {}

  @Get('authz-cache')
  authzCache(): AuthzCacheStats {
    return this.cache.stats();
  }
}
