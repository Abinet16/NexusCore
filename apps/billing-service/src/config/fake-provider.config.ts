/**
 * FakePaymentProvider opt-in (SECURITY-REVIEW-P11 R-5). The fake accepts any webhook signed with a shared
 * secret and "succeeds" payments without a real provider, so it must never be reachable by accident:
 *
 *   - it is registered only when `FAKE_PAYMENT_PROVIDER_ENABLED=true` AND `NODE_ENV !== 'production'`;
 *   - the flag set in production refuses to boot (misconfiguration, not a silent no-op);
 *   - when enabled outside `NODE_ENV=test`, `FAKE_PROVIDER_WEBHOOK_SECRET` must be configured (>= 8 chars);
 *     tests (`NODE_ENV=test`) default it to a fixed value.
 *
 * Shared by billing-service and the worker (the worker verifies/charges through the same registry).
 */
import { z } from 'zod';

export const TEST_FAKE_PROVIDER_WEBHOOK_SECRET = 'dev-fake-webhook-secret';

export const fakeProviderEnv = {
  FAKE_PAYMENT_PROVIDER_ENABLED: z
    .enum(['true', 'false', '1', '0', ''])
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
  FAKE_PROVIDER_WEBHOOK_SECRET: z
    .string()
    .optional()
    .transform((v) => (v === '' ? undefined : v))
    .pipe(z.string().min(8).optional()),
};

interface FakeProviderConfig {
  NODE_ENV: string;
  FAKE_PAYMENT_PROVIDER_ENABLED: boolean;
  FAKE_PROVIDER_WEBHOOK_SECRET?: string | undefined;
}

/** Zod refinement: rejects the flag in production and a missing secret outside tests; defaults the secret in tests. */
export function applyFakeProviderRules<T extends FakeProviderConfig>(config: T, ctx: z.RefinementCtx): T {
  if (config.FAKE_PAYMENT_PROVIDER_ENABLED && config.NODE_ENV === 'production') {
    ctx.addIssue({
      code: 'custom',
      path: ['FAKE_PAYMENT_PROVIDER_ENABLED'],
      message: 'must not be enabled when NODE_ENV=production (the fake payment provider is for dev/e2e only)',
    });
  }
  if (config.FAKE_PAYMENT_PROVIDER_ENABLED && config.NODE_ENV !== 'test' && !config.FAKE_PROVIDER_WEBHOOK_SECRET) {
    ctx.addIssue({
      code: 'custom',
      path: ['FAKE_PROVIDER_WEBHOOK_SECRET'],
      message: 'is required when FAKE_PAYMENT_PROVIDER_ENABLED=true (min 8 characters)',
    });
  }
  return config.FAKE_PAYMENT_PROVIDER_ENABLED && config.NODE_ENV === 'test' && !config.FAKE_PROVIDER_WEBHOOK_SECRET
    ? { ...config, FAKE_PROVIDER_WEBHOOK_SECRET: TEST_FAKE_PROVIDER_WEBHOOK_SECRET }
    : config;
}
