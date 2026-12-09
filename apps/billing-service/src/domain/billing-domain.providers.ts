/** Providers of the billing domain shared by billing-service (HTTP) and the worker (BillingDomainModule). */
import type { Provider } from '@nestjs/common';

import { AccountProvisioningService } from '../modules/accounts/application/account-provisioning.service.js';
import { ProvisioningRepository } from '../modules/accounts/infrastructure/provisioning.repository.js';
import { EntitlementChangeService } from '../modules/entitlements/application/entitlement-change.service.js';
import { EntitlementsService } from '../modules/entitlements/application/entitlements.service.js';
import { EntitlementsVersionPublisher } from '../modules/entitlements/infrastructure/entitlements-version.adapter.js';
import { EntitlementsRepository } from '../modules/entitlements/infrastructure/entitlements.repository.js';
import { OverridesRepository } from '../modules/entitlements/infrastructure/overrides.repository.js';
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
