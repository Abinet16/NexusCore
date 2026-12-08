/**
 * Tenant billing routes of Phase 5 (API-CONTRACTS §6.9, §6.12) under `/api/v1/orgs/:orgId/billing`.
 * Authentication + permissions by the global PrincipalGuard (core resolves the principal); billing stays
 * reachable while the org is suspended (to pay), so every route carries @AllowSuspendedOrg.
 */
import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  cancelSubscriptionRequestSchema,
  changePlanRequestSchema,
  type ChangePlanResponse,
  emptyCommandRequestSchema,
  type EntitlementSnapshot,
  listPlansQuerySchema,
  type PlanWithPrices,
  startTrialRequestSchema,
  subscriptionHistoryQuerySchema,
  type SubscriptionEventView,
  type SubscriptionView,
} from '@nexuscore/contracts';
import {
  AllowSuspendedOrg,
  createZodDto,
  MemberOnly,
  type PaginatedResult,
  RequirePermissions,
} from '@nexuscore/service-kit';

import { CatalogService } from '../../catalog/application/catalog.service.js';
import { EntitlementsService } from '../../entitlements/application/entitlements.service.js';
import { CurrentTenant } from '../../principal/platform-roles.decorator.js';
import type { BillingTenant } from '../../principal/principal.types.js';
import type { BillingActor } from '../../shared/billing-actor.js';
import { SubscriptionsService } from '../application/subscriptions.service.js';

class ListPlansQueryDto extends createZodDto(listPlansQuerySchema) {}
class StartTrialDto extends createZodDto(startTrialRequestSchema) {}
class ChangePlanDto extends createZodDto(changePlanRequestSchema) {}
class CancelDto extends createZodDto(cancelSubscriptionRequestSchema) {}
class EmptyDto extends createZodDto(emptyCommandRequestSchema) {}
class HistoryQueryDto extends createZodDto(subscriptionHistoryQuerySchema) {}

const actorOf = (t: BillingTenant): BillingActor => ({ type: 'user', userId: t.userId });

@ApiTags('billing')
@ApiCookieAuth()
@AllowSuspendedOrg()
@Controller('orgs/:orgId/billing')
export class BillingController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly catalog: CatalogService,
    private readonly entitlements: EntitlementsService,
  ) {}

  @Get('plans')
  @RequirePermissions('billing.read')
  async plans(@CurrentTenant() t: BillingTenant, @Query() q: ListPlansQueryDto): Promise<PlanWithPrices[]> {
    const current = await this.subscriptions.current(t.organizationId);
    return this.catalog.plansFor(current?.plan.key ?? null, q.currency);
  }

  @Get('subscription')
  @RequirePermissions('billing.read')
  subscription(@CurrentTenant() t: BillingTenant): Promise<SubscriptionView | null> {
    return this.subscriptions.current(t.organizationId);
  }

  @Get('subscription/history')
  @RequirePermissions('billing.read')
  history(
    @CurrentTenant() t: BillingTenant,
    @Query() q: HistoryQueryDto,
  ): Promise<PaginatedResult<SubscriptionEventView>> {
    return this.subscriptions.history(t.organizationId, q.page, q.pageSize);
  }

  @Post('subscription/trial')
  @HttpCode(201)
  @RequirePermissions('billing.manage')
  @ApiOperation({ summary: 'Start the one trial of the organization (replaces a free subscription)' })
  trial(@CurrentTenant() t: BillingTenant, @Body() body: StartTrialDto): Promise<SubscriptionView> {
    return this.subscriptions.startTrial(t.organizationId, body.planPriceId, actorOf(t));
  }

  @Post('subscription/change-plan')
  @HttpCode(200)
  @RequirePermissions('billing.manage')
  @ApiOperation({ summary: 'Change plan without payment (paid changes → 422 payment_required until Phase 6)' })
  changePlan(@CurrentTenant() t: BillingTenant, @Body() body: ChangePlanDto): Promise<ChangePlanResponse> {
    return this.subscriptions.changePlan(t.organizationId, body.planPriceId, actorOf(t));
  }

  @Post('subscription/cancel')
  @HttpCode(200)
  @RequirePermissions('billing.manage')
  cancel(@CurrentTenant() t: BillingTenant, @Body() body: CancelDto): Promise<SubscriptionView> {
    return this.subscriptions.cancel(t.organizationId, body, actorOf(t));
  }

  @Post('subscription/resume')
  @HttpCode(200)
  @RequirePermissions('billing.manage')
  resume(@CurrentTenant() t: BillingTenant, @Body() _body: EmptyDto): Promise<SubscriptionView> {
    return this.subscriptions.resume(t.organizationId, actorOf(t));
  }

  @Get('entitlements')
  @MemberOnly()
  async snapshot(@CurrentTenant() t: BillingTenant): Promise<EntitlementSnapshot> {
    return (await this.entitlements.snapshot(t.organizationId)).snapshot;
  }
}
