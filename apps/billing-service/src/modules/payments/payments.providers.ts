/**
 * PaymentsModule wiring. Real adapters (stripe / chapa / arifpay) arrive later and are added to
 * `buildProviders`; the FakePaymentProvider is registered only when NODE_ENV is `test` or `development`
 * and no real adapter occupies the key.
 */
import type { PaymentProvider } from '@nexuscore/contracts';
import { SERVICE_CONFIG } from '@nexuscore/service-kit';
import type { Provider } from '@nestjs/common';

import type { BillingServiceConfig } from '../../config/billing-service.config.js';
import { PaymentsService } from './application/payments.service.js';
import { PaymentsController } from './controllers/payments.controller.js';
import { IdempotencyInterceptor } from './controllers/idempotency.interceptor.js';
import { PaymentProviderRegistry } from './domain/provider-registry.js';
import { FakePaymentProvider } from './infrastructure/providers/fake-payment.provider.js';
import { PaymentsRepository } from './infrastructure/payments.repository.js';
import { PAYMENT_PROVIDER_REGISTRY } from './payments.tokens.js';

export const buildProviders = (config: Pick<BillingServiceConfig, 'NODE_ENV'>): PaymentProvider[] => {
  const real: PaymentProvider[] = []; // real adapters: P6 follow-ups
  if (config.NODE_ENV === 'production') return real;
  const taken = new Set(real.map((p) => p.key));
  return [
    ...real,
    ...[new FakePaymentProvider('stripe', ['USD']), new FakePaymentProvider('chapa', ['ETB'])].filter((p) => !taken.has(p.key)),
  ];
};

export const PAYMENTS_CONTROLLERS = [PaymentsController];
export const PAYMENTS_PROVIDERS: Provider[] = [
  PaymentsRepository,
  PaymentsService,
  IdempotencyInterceptor,
  {
    provide: PAYMENT_PROVIDER_REGISTRY,
    inject: [SERVICE_CONFIG],
    useFactory: (config: BillingServiceConfig) => new PaymentProviderRegistry(buildProviders(config)),
  },
];
