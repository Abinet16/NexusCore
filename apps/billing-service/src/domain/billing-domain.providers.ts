/** Providers of the billing domain shared by billing-service (HTTP) and the worker (BillingDomainModule). */
import type { Provider } from '@nestjs/common';

import { AccountProvisioningService } from '../modules/accounts/application/account-provisioning.service.js';
import { ProvisioningRepository } from '../modules/accounts/infrastructure/provisioning.repository.js';
import { EntitlementChangeService } from '../modules/entitlements/application/entitlement-change.service.js';
import { EntitlementsService } from '../modules/entitlements/application/entitlements.service.js';
import { EntitlementsVersionPublisher } from '../modules/entitlements/infrastructure/entitlements-version.adapter.js';
import { EntitlementsRepository } from '../modules/entitlements/infrastructure/entitlements.repository.js';
import { OverridesRepository } from '../modules/entitlements/infrastructure/overrides.repository.js';
import { PaidInvoiceIntentService } from '../modules/checkout/application/paid-invoice-intent.service.js';
import { InvoicesService } from '../modules/invoices/application/invoices.service.js';
import { InvoicesRepository } from '../modules/invoices/infrastructure/invoices.repository.js';
import { PaymentsService } from '../modules/payments/application/payments.service.js';
import { PaymentsRepository } from '../modules/payments/infrastructure/payments.repository.js';
import { RenewalsService } from '../modules/renewals/application/renewals.service.js';
import { RenewalsRepository } from '../modules/renewals/infrastructure/renewals.repository.js';
import { UsageFlushService } from '../modules/usage/application/usage-flush.service.js';
import { UsageService } from '../modules/usage/application/usage.service.js';
import { UsageRepository } from '../modules/usage/infrastructure/usage.repository.js';
import { BillingSettingsRepository } from '../modules/settings/infrastructure/billing-settings.repository.js';
import { SubscriptionLifecycleService } from '../modules/subscriptions/application/subscription-lifecycle.service.js';
import { SubscriptionTransitions } from '../modules/subscriptions/application/subscription-transitions.service.js';
import { SubscriptionsRepository } from '../modules/subscriptions/infrastructure/subscriptions.repository.js';
import { BillingTransactionHost } from './tokens.js';

export const BILLING_DOMAIN_PROVIDERS: Provider[] = [
  BillingTransactionHost,
  BillingSettingsRepository,
  EntitlementsRepository,
  OverridesRepository,
  EntitlementsService,
  EntitlementsVersionPublisher,
  EntitlementChangeService,
  SubscriptionsRepository,
  SubscriptionTransitions,
  SubscriptionLifecycleService,
  ProvisioningRepository,
  AccountProvisioningService,
  UsageRepository,
  UsageService,
  UsageFlushService,
];

/**
 * Extra providers the worker needs for renewals / collection / reconciliation (P6-8). billing-service already
 * registers the invoice and payment providers itself (BillingModule) and only adds the Renewals* ones.
 * `PAYMENT_PROVIDER_REGISTRY` is supplied by BillingDomainModule from the worker's provider configuration.
 */
export const BILLING_RENEWAL_PROVIDERS: Provider[] = [RenewalsRepository, RenewalsService];
export const BILLING_WORKER_PAYMENT_PROVIDERS: Provider[] = [
  InvoicesRepository,
  InvoicesService,
  PaymentsRepository,
  PaidInvoiceIntentService,
  PaymentsService,
  ...BILLING_RENEWAL_PROVIDERS,
];
