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
import { WebhooksService } from './application/webhooks.service.js';
import { AdminWebhookEventsController, WebhooksController } from './controllers/webhooks.controller.js';
import { WebhooksRepository } from './infrastructure/webhooks.repository.js';
import { PaymentsController } from './controllers/payments.controller.js';
import { IdempotencyInterceptor } from './controllers/idempotency.interceptor.js';
import { PaymentProviderRegistry } from './domain/provider-registry.js';
import { ChapaClient } from './infrastructure/providers/chapa-client.js';
import { ChapaPaymentProvider } from './infrastructure/providers/chapa-payment.provider.js';
import { StripeClient } from './infrastructure/providers/stripe-client.js';
import { StripePaymentProvider } from './infrastructure/providers/stripe-payment.provider.js';
import { FakePaymentProvider } from './infrastructure/providers/fake-payment.provider.js';
import { PaymentsRepository } from './infrastructure/payments.repository.js';
import { PAYMENT_PROVIDER_REGISTRY } from './payments.tokens.js';

export const buildProviders = (config: Pick<BillingServiceConfig, 'NODE_ENV'> &
    Partial<Pick<BillingServiceConfig, 'FAKE_PROVIDER_WEBHOOK_SECRET' | 'STRIPE_SECRET_KEY' | 'STRIPE_WEBHOOK_SECRET' | 'CHAPA_SECRET_KEY' | 'CHAPA_WEBHOOK_SECRET'>>): PaymentProvider[] => {
  const real: PaymentProvider[] = []; // arifpay: P6 follow-up
  if (config.STRIPE_SECRET_KEY && config.STRIPE_WEBHOOK_SECRET) {
    real.push(new StripePaymentProvider(new StripeClient({ secretKey: config.STRIPE_SECRET_KEY }), config.STRIPE_WEBHOOK_SECRET));
  }
  if (config.CHAPA_SECRET_KEY && config.CHAPA_WEBHOOK_SECRET) {
    real.push(new ChapaPaymentProvider(new ChapaClient({ secretKey: config.CHAPA_SECRET_KEY }), config.CHAPA_WEBHOOK_SECRET));
  }
  if (config.NODE_ENV === 'production') return real;
  const taken = new Set(real.map((p) => p.key));
  return [
    ...real,
    ...[new FakePaymentProvider('stripe', ['USD'], config.FAKE_PROVIDER_WEBHOOK_SECRET),
      new FakePaymentProvider('chapa', ['ETB'], config.FAKE_PROVIDER_WEBHOOK_SECRET),
    ].filter((p) => !taken.has(p.key)),
  ];
};

export const PAYMENTS_CONTROLLERS = [PaymentsController, WebhooksController, AdminWebhookEventsController];
export const PAYMENTS_PROVIDERS: Provider[] = [
  PaymentsRepository,
  PaymentsService,
  WebhooksRepository,
  WebhooksService,
  IdempotencyInterceptor,
  {
    provide: PAYMENT_PROVIDER_REGISTRY,
    inject: [SERVICE_CONFIG],
    useFactory: (config: BillingServiceConfig) => new PaymentProviderRegistry(buildProviders(config)),
  },
];
