/** billing-service configuration (ARCHITECTURE §12), validated at boot. */
import { baseServiceEnv, loadConfig } from '@nexuscore/service-kit';
import { z } from 'zod';

import { applyFakeProviderRules, fakeProviderEnv } from './fake-provider.config.js';

const optionalSecret = z.string().optional();

export const billingServiceEnv = baseServiceEnv
  .extend({
    SERVICE_NAME: z.literal('billing-service').default('billing-service'),
    PORT: z.coerce.number().int().min(0).max(65_535).default(4300),
    INTERNAL_PORT: z.coerce.number().int().min(0).max(65_535).default(4200),
    BILLING_DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// URL'),
    CORE_INTERNAL_URL: z.url(),
    // Idempotent boot-time upsert of module features from bundled manifests (PLUGIN-ARCHITECTURE §3b).
    FEATURE_CATALOG_SYNC_ENABLED: z
      .enum(['true', 'false', '1', '0'])
      .default('true')
      .transform((v) => v === 'true' || v === '1'),
    // Payment providers (billing-service + worker only; SECURITY §3.10a). Required per provider from Phase 6.
    STRIPE_SECRET_KEY: optionalSecret,
    STRIPE_WEBHOOK_SECRET: optionalSecret,
    CHAPA_SECRET_KEY: optionalSecret,
    CHAPA_WEBHOOK_SECRET: optionalSecret,
    ARIFPAY_API_KEY: optionalSecret,
    ARIFPAY_WEBHOOK_SECRET: optionalSecret,
    ARIFPAY_BENEFICIARY_ACCOUNT: z
      .string()
      .optional()
      .transform((v) => v || undefined),
    ARIFPAY_BENEFICIARY_BANK: z
      .string()
      .optional()
      .transform((v) => v || undefined),
    // Local directory of rendered invoice PDFs (same value as the worker's INVOICE_PDF_DIR; MinIO/S3 is a stub).
    INVOICE_PDF_DIR: z.string().min(1).default('./var/invoices'),
    // FakePaymentProvider: opt-in (FAKE_PAYMENT_PROVIDER_ENABLED=true), never in production, secret required outside tests.
    ...fakeProviderEnv,
  })
  .transform((config, ctx) => applyFakeProviderRules(config, ctx));

export type BillingServiceConfig = z.infer<typeof billingServiceEnv>;

export const loadBillingServiceConfig = (env: NodeJS.ProcessEnv = process.env): BillingServiceConfig =>
  loadConfig(billingServiceEnv, env);
