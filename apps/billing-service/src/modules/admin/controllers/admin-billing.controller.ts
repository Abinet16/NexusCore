/**
 * Platform-admin billing routes of Phase 5 (API-CONTRACTS §6.16 (B)); role checked by the PrincipalGuard
 * (§10 step 6). Path params are `organizationId` (never `orgId`): these are not tenant routes.
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import {
  type AdminInvoiceSummaryView,
  type AdminInvoiceView,
  adminListInvoicesQuerySchema,
  adminListPaymentsQuerySchema,
  type AdminPaymentView,
  adminEnsureAccountRequestSchema,
  adminRefundPaymentRequestSchema,
  type RefundView,
  adminVoidInvoiceRequestSchema,
  type InvoiceView,
  addPlanPriceRequestSchema,
  adminListSubscriptionsQuerySchema,
  adminTransitionRequestSchema,
  createPlanRequestSchema,
  type AdminSubscriptionView,
  type EnsureBillingAccountResponse,
  type EntitlementOverrideView,
  type FeatureView,
  type PlanPriceView,
  type PublicPlan,
  setPlanEntitlementsRequestSchema,
  type SubscriptionView,
  updatePlanRequestSchema,
  upsertEntitlementOverrideRequestSchema,
} from '@nexuscore/contracts';
import { createZodDto, paginated, type PaginatedResult } from '@nexuscore/service-kit';

import { AccountProvisioningService } from '../../accounts/application/account-provisioning.service.js';
import { type AdminPlanView, CatalogAdminService } from '../../catalog/application/catalog-admin.service.js';
import { CatalogService } from '../../catalog/application/catalog.service.js';
import { PaymentsQueryService } from '../../payments/application/payments-query.service.js';
import { PaymentsService } from '../../payments/application/payments.service.js';
import { IdempotencyInterceptor } from '../../payments/controllers/idempotency.interceptor.js';
import { InvoicesService } from '../../invoices/application/invoices.service.js';
import { EntitlementOverridesService } from '../../entitlements/application/entitlement-overrides.service.js';
import { CurrentPrincipal, PlatformRoles } from '../../principal/platform-roles.decorator.js';
import type { BillingPrincipal } from '../../principal/principal.types.js';
import { SubscriptionsService } from '../../subscriptions/application/subscriptions.service.js';
import { toAdminSubscriptionView } from '../../subscriptions/application/subscription-view.js';
import { SubscriptionsRepository } from '../../subscriptions/infrastructure/subscriptions.repository.js';
import { toDbStatus } from '../../shared/billing-mappers.js';

class UpsertOverrideDto extends createZodDto(upsertEntitlementOverrideRequestSchema) {}
class TransitionDto extends createZodDto(adminTransitionRequestSchema) {}
class VoidInvoiceDto extends createZodDto(adminVoidInvoiceRequestSchema) {}
class RefundDto extends createZodDto(adminRefundPaymentRequestSchema) {}
class EnsureDto extends createZodDto(adminEnsureAccountRequestSchema) {}
class CreatePlanDto extends createZodDto(createPlanRequestSchema) {}
class UpdatePlanDto extends createZodDto(updatePlanRequestSchema) {}
class SetPlanEntitlementsDto extends createZodDto(setPlanEntitlementsRequestSchema) {}
class AddPriceDto extends createZodDto(addPlanPriceRequestSchema) {}
class ListPaymentsDto extends createZodDto(adminListPaymentsQuerySchema) {}
class ListInvoicesDto extends createZodDto(adminListInvoicesQuerySchema) {}
class ListSubscriptionsDto extends createZodDto(adminListSubscriptionsQuerySchema) {}

const admin = (p: BillingPrincipal) => ({ type: 'platform_admin' as const, userId: p.userId });

@ApiTags('admin-billing')
@ApiCookieAuth()
@Controller('admin/billing')
export class AdminBillingController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly catalogAdmin: CatalogAdminService,
    private readonly overrides: EntitlementOverridesService,
    private readonly subscriptions: SubscriptionsService,
    private readonly subscriptionRows: SubscriptionsRepository,
    private readonly provisioning: AccountProvisioningService,
    private readonly invoices: InvoicesService,
    private readonly payments: PaymentsService,
    private readonly paymentQueries: PaymentsQueryService,
  ) {}

  @Get('plans')
  @PlatformRoles('platform_support', 'platform_admin')
  plans(@Query('includeInactive') includeInactive?: string): Promise<PublicPlan[]> {
    return this.catalog.adminPlans(includeInactive === 'true');
  }

  @Post('plans')
  @PlatformRoles('platform_admin')
  createPlan(@CurrentPrincipal() p: BillingPrincipal, @Body() body: CreatePlanDto): Promise<AdminPlanView> {
    return this.catalogAdmin.createPlan(body, admin(p));
  }

  @Patch('plans/:planId')
  @PlatformRoles('platform_admin')
  updatePlan(
    @CurrentPrincipal() p: BillingPrincipal,
    @Param('planId') planId: string,
    @Body() body: UpdatePlanDto,
  ): Promise<AdminPlanView> {
    return this.catalogAdmin.updatePlan(planId, body, admin(p));
  }

  @Put('plans/:planId/entitlements')
  @PlatformRoles('platform_admin')
  setPlanEntitlements(
    @CurrentPrincipal() p: BillingPrincipal,
    @Param('planId') planId: string,
    @Body() body: SetPlanEntitlementsDto,
  ): Promise<AdminPlanView> {
    return this.catalogAdmin.setEntitlements(planId, body, admin(p));
  }

  @Post('plans/:planId/prices')
  @PlatformRoles('platform_admin')
  addPrice(
    @CurrentPrincipal() p: BillingPrincipal,
    @Param('planId') planId: string,
    @Body() body: AddPriceDto,
  ): Promise<PlanPriceView> {
    return this.catalogAdmin.addPrice(planId, body, admin(p));
  }

  @Post('plan-prices/:priceId/deactivate')
  @HttpCode(200)
  @PlatformRoles('platform_admin')
  deactivatePrice(@CurrentPrincipal() p: BillingPrincipal, @Param('priceId') priceId: string): Promise<PlanPriceView> {
    return this.catalogAdmin.deactivatePrice(priceId, admin(p));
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

  @Get('invoices')
  @PlatformRoles('platform_support', 'platform_admin')
  listInvoices(@Query() q: ListInvoicesDto): Promise<PaginatedResult<AdminInvoiceSummaryView>> {
    return this.invoices.adminList(q);
  }

  @Get('invoices/:invoiceId')
  @PlatformRoles('platform_support', 'platform_admin')
  invoice(@Param('invoiceId') invoiceId: string): Promise<AdminInvoiceView> {
    return this.invoices.adminGet(invoiceId);
  }

  @Get('payments')
  @PlatformRoles('platform_support', 'platform_admin')
  listPayments(@Query() q: ListPaymentsDto): Promise<PaginatedResult<AdminPaymentView>> {
    return this.paymentQueries.adminList(q);
  }

  @Get('payments/:paymentId')
  @PlatformRoles('platform_support', 'platform_admin')
  payment(@Param('paymentId') paymentId: string): Promise<AdminPaymentView> {
    return this.paymentQueries.adminGet(paymentId);
  }

  @Post('invoices/:invoiceId/void')
  @HttpCode(200)
  @PlatformRoles('platform_admin')
  voidInvoice(
    @CurrentPrincipal() p: BillingPrincipal,
    @Param('invoiceId') invoiceId: string,
    @Body() body: VoidInvoiceDto,
  ): Promise<InvoiceView> {
    return this.invoices.adminVoid(invoiceId, admin(p), body.reason);
  }

  @Post('payments/:paymentId/refund')
  @HttpCode(200)
  @PlatformRoles('platform_admin')
  @UseInterceptors(IdempotencyInterceptor)
  async refundPayment(
    @CurrentPrincipal() p: BillingPrincipal,
    @Param('paymentId') paymentId: string,
    @Body() body: RefundDto,
    @Headers('idempotency-key') idempotencyKey: string,
  ): Promise<RefundView> {
    const organizationId = await this.payments.organizationOf(paymentId);
    return this.payments.refund(organizationId, paymentId, body.amountMinor, body.reason, admin(p), idempotencyKey);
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
