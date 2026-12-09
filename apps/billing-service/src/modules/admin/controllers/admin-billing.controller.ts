/**
 * Platform-admin billing routes of Phase 5 (API-CONTRACTS §6.16 (B)); role checked by the PrincipalGuard
 * (§10 step 6). Path params are `organizationId` (never `orgId`): these are not tenant routes.
 */
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import {
  adminEnsureAccountRequestSchema,
  adminListSubscriptionsQuerySchema,
  adminTransitionRequestSchema,
  type AdminSubscriptionView,
  type EnsureBillingAccountResponse,
  type EntitlementOverrideView,
  type FeatureView,
  type PublicPlan,
  type SubscriptionView,
  upsertEntitlementOverrideRequestSchema,
} from '@nexuscore/contracts';
import { createZodDto, paginated, type PaginatedResult } from '@nexuscore/service-kit';

import { AccountProvisioningService } from '../../accounts/application/account-provisioning.service.js';
import { CatalogService } from '../../catalog/application/catalog.service.js';
import { EntitlementOverridesService } from '../../entitlements/application/entitlement-overrides.service.js';
import { CurrentPrincipal, PlatformRoles } from '../../principal/platform-roles.decorator.js';
import type { BillingPrincipal } from '../../principal/principal.types.js';
import { SubscriptionsService } from '../../subscriptions/application/subscriptions.service.js';
import { toAdminSubscriptionView } from '../../subscriptions/application/subscription-view.js';
import { SubscriptionsRepository } from '../../subscriptions/infrastructure/subscriptions.repository.js';
import { toDbStatus } from '../../shared/billing-mappers.js';

class UpsertOverrideDto extends createZodDto(upsertEntitlementOverrideRequestSchema) {}
class TransitionDto extends createZodDto(adminTransitionRequestSchema) {}
class EnsureDto extends createZodDto(adminEnsureAccountRequestSchema) {}
class ListSubscriptionsDto extends createZodDto(adminListSubscriptionsQuerySchema) {}

const admin = (p: BillingPrincipal) => ({ type: 'platform_admin' as const, userId: p.userId });

@ApiTags('admin-billing')
@ApiCookieAuth()
@Controller('admin/billing')
export class AdminBillingController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly overrides: EntitlementOverridesService,
    private readonly subscriptions: SubscriptionsService,
    private readonly subscriptionRows: SubscriptionsRepository,
    private readonly provisioning: AccountProvisioningService,
  ) {}

  @Get('plans')
  @PlatformRoles('platform_support', 'platform_admin')
  plans(@Query('includeInactive') includeInactive?: string): Promise<PublicPlan[]> {
    return this.catalog.adminPlans(includeInactive === 'true');
  }

  @Get('features')
  @PlatformRoles('platform_support', 'platform_admin')
  features(): Promise<FeatureView[]> {
    return this.catalog.features();
  }

  @Get('subscriptions')
  @PlatformRoles('platform_support', 'platform_admin')
  async listSubscriptions(@Query() q: ListSubscriptionsDto): Promise<PaginatedResult<AdminSubscriptionView>> {
    const { rows, total } = await this.subscriptionRows.adminList({
      page: q.page,
      pageSize: q.pageSize,
      ...(q.status ? { status: toDbStatus(q.status) } : {}),
      ...(q.planKey ? { planKey: q.planKey } : {}),
      ...(q.organizationId ? { organizationId: q.organizationId } : {}),
    });
    return paginated(rows.map(toAdminSubscriptionView), {
      type: 'page',
      page: q.page,
      pageSize: q.pageSize,
      totalItems: total,
      totalPages: Math.ceil(total / q.pageSize),
    });
  }

  @Post('subscriptions/:subscriptionId/transition')
  @HttpCode(200)
  @PlatformRoles('platform_admin')
  transition(
    @CurrentPrincipal() p: BillingPrincipal,
    @Param('subscriptionId') id: string,
    @Body() body: TransitionDto,
  ): Promise<SubscriptionView> {
    return this.subscriptions.adminTransition(
      id,
      { to: body.to, reason: body.reason, ...(body.note ? { note: body.note } : {}) },
      admin(p),
    );
  }

  @Get('organizations/:organizationId/entitlement-overrides')
  @PlatformRoles('platform_support', 'platform_admin')
  listOverrides(@Param('organizationId') organizationId: string): Promise<EntitlementOverrideView[]> {
    return this.overrides.list(organizationId);
  }

  @Put('organizations/:organizationId/entitlement-overrides')
  @PlatformRoles('platform_admin')
  upsertOverride(
    @CurrentPrincipal() p: BillingPrincipal,
    @Param('organizationId') organizationId: string,
    @Body() body: UpsertOverrideDto,
  ): Promise<EntitlementOverrideView> {
    return this.overrides.upsert(organizationId, body, admin(p));
  }

  @Delete('organizations/:organizationId/entitlement-overrides/:featureKey')
  @HttpCode(204)
  @PlatformRoles('platform_admin')
  async removeOverride(
    @CurrentPrincipal() p: BillingPrincipal,
    @Param('organizationId') organizationId: string,
    @Param('featureKey') featureKey: string,
  ): Promise<void> {
    await this.overrides.remove(organizationId, featureKey, admin(p));
  }

  @Post('accounts/:organizationId/ensure')
  @HttpCode(200)
  @PlatformRoles('platform_admin')
  ensure(
    @CurrentPrincipal() p: BillingPrincipal,
    @Param('organizationId') organizationId: string,
    @Body() body: EnsureDto,
  ): Promise<EnsureBillingAccountResponse> {
    return this.provisioning.ensure(organizationId, body.organizationName, admin(p));
  }
}
