import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import {
  type ConsumeUsageResponse,
  consumeUsageRequestSchema,
  type EnsureBillingAccountResponse,
  ensureBillingAccountRequestSchema,
  type EntitlementSnapshotResponse,
} from '@nexuscore/contracts';
import { AppException, createZodDto, Public, RequireServiceScopes, ServiceTokenGuard } from '@nexuscore/service-kit';

import { AccountProvisioningService } from '../modules/accounts/application/account-provisioning.service.js';
import { EntitlementsService } from '../modules/entitlements/application/entitlements.service.js';
import { UsageService } from '../modules/usage/application/usage.service.js';
import { SYSTEM_ACTOR } from '../modules/shared/billing-actor.js';

class EnsureDto extends createZodDto(ensureBillingAccountRequestSchema) {}
class ConsumeDto extends createZodDto(consumeUsageRequestSchema) {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const orgId = (id: string) => {
  if (!UUID.test(id)) throw new AppException('NOT_FOUND', 'Organization not found.');
  return id.toLowerCase();
};

/** billing-service internal API (API-CONTRACTS §8) on the internal listener only (:4200). */
@Public()
@ApiExcludeController()
@UseGuards(ServiceTokenGuard)
@Controller('internal/v1')
export class BillingInternalController {
  constructor(
    private readonly entitlements: EntitlementsService,
    private readonly provisioning: AccountProvisioningService,
    private readonly usage: UsageService,
  ) {}

  @Get('entitlements/:organizationId')
  @RequireServiceScopes('entitlements:read')
  snapshot(@Param('organizationId') organizationId: string): Promise<EntitlementSnapshotResponse> {
    return this.entitlements.snapshot(orgId(organizationId));
  }

  @Post('accounts/:organizationId/ensure')
  @HttpCode(200)
  @RequireServiceScopes('accounts:write')
  ensure(
    @Param('organizationId') organizationId: string,
    @Body() body: EnsureDto,
  ): Promise<EnsureBillingAccountResponse> {
    return this.provisioning.ensure(orgId(organizationId), body.organizationName, SYSTEM_ACTOR);
  }

  @Post('usage/consume')
  @HttpCode(200)
  @RequireServiceScopes('usage:write')
  async consume(@Body() body: ConsumeDto): Promise<ConsumeUsageResponse> {
    const r = await this.usage.consume(body.organizationId.toLowerCase(), body.meterKey, body.quantity, {
      ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
      source: 'internal',
    });
    return { ...r, remaining: r.limit === null ? null : Math.max(0, r.limit - r.used) };
  }
}
