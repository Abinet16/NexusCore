import { Controller, Get, UseGuards } from '@nestjs/common';
import type { ServiceName, ServiceTokenClaims } from '@nexuscore/contracts';
import { Public, ServiceCaller, ServiceTokenGuard } from '@nexuscore/service-kit';
import { ApiExcludeController } from '@nestjs/swagger';

export interface InternalPingResponse {
  service: ServiceName;
  caller: ServiceName;
  receivedAt: string;
}

/**
 * GET /internal/v1/ping on the internal listener (:4100) — proves signed service-to-service calls
 * (P2-13). Any permitted caller (INTERNAL_SCOPE_MATRIX: billing-service, worker) with a valid token.
 */
@Public()
@ApiExcludeController()
@UseGuards(ServiceTokenGuard)
@Controller('internal/v1')
export class InternalPingController {
  @Get('ping')
  ping(@ServiceCaller() caller: ServiceTokenClaims): InternalPingResponse {
    return { service: 'core-api', caller: caller.iss, receivedAt: new Date().toISOString() };
  }
}
