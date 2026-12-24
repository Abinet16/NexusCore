/**
 * billing-service business modules of Phase 5 (catalog, subscriptions, entitlements, admin, internal API).
 * Domain providers are shared with the worker (BILLING_DOMAIN_PROVIDERS); `BILLING_DB` is the SYSTEM-wrapped PrismaService (RLS bypass).
 */
import { Module } from '@nestjs/common';
import { FixedWindowRateLimiter } from '@nexuscore/service-kit';

import { BILLING_DOMAIN_PROVIDERS, BILLING_RENEWAL_PROVIDERS } from '../domain/billing-domain.providers.js';
import { BillingInternalController } from '../internal/billing-internal.controller.js';
import { InternalModule } from '../internal/internal.module.js';
import { CoreDirectoryAdapter } from './accounts/infrastructure/core-directory.adapter.js';
import { AdminBillingController } from './admin/controllers/admin-billing.controller.js';
import { BillingProfileController } from './accounts/controllers/billing-profile.controller.js';
import { CheckoutService } from './checkout/application/checkout.service.js';
import { CheckoutController } from './checkout/controllers/checkout.controller.js';
import { CatalogAdminService } from './catalog/application/catalog-admin.service.js';
import { CatalogService } from './catalog/application/catalog.service.js';
import { PublicPlansController } from './catalog/controllers/public-plans.controller.js';
import { CatalogAdminRepository } from './catalog/infrastructure/catalog-admin.repository.js';
import { CatalogRepository } from './catalog/infrastructure/catalog.repository.js';
import { FeatureCatalogSyncRepository } from './catalog/infrastructure/feature-catalog-sync.repository.js';
import { FeatureCatalogSyncService } from './catalog/application/feature-catalog-sync.service.js';
import { EntitlementOverridesService } from './entitlements/application/entitlement-overrides.service.js';
import { BillingProfileService } from './accounts/application/billing-profile.service.js';
import { InvoicePdfService } from './invoices/application/invoice-pdf.service.js';
import { InvoicesService } from './invoices/application/invoices.service.js';
import { InvoicesController } from './invoices/controllers/invoices.controller.js';
import { InvoicesRepository } from './invoices/infrastructure/invoices.repository.js';
import { PAYMENTS_CONTROLLERS, PAYMENTS_PROVIDERS } from './payments/payments.providers.js';
import { UsageController } from './usage/controllers/usage.controller.js';
import { SubscriptionsService } from './subscriptions/application/subscriptions.service.js';
import { BillingController } from './subscriptions/controllers/billing.controller.js';

@Module({
  imports: [InternalModule],
  controllers: [
    BillingProfileController,
    BillingController,
    CheckoutController,
    PublicPlansController,
    AdminBillingController,
    BillingInternalController,
    UsageController,
    InvoicesController,
    ...PAYMENTS_CONTROLLERS,
  ],
  providers: [
    ...BILLING_DOMAIN_PROVIDERS,
    CheckoutService,
    CatalogAdminRepository,
    CatalogAdminService,
    CatalogRepository,
    CatalogService,
    CoreDirectoryAdapter,
    EntitlementOverridesService,
    FixedWindowRateLimiter, // public plans + webhooks (R-3)
    FeatureCatalogSyncRepository,
    FeatureCatalogSyncService,
    InvoicesRepository,
    InvoicesService,
    InvoicePdfService,
    BillingProfileService,
    SubscriptionsService,
    ...PAYMENTS_PROVIDERS,
    ...BILLING_RENEWAL_PROVIDERS,
  ],
})
export class BillingModule {}
