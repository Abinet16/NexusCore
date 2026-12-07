/** core-api configuration (ARCHITECTURE §12), validated at boot. */
import { baseServiceEnv, loadConfig } from '@nexuscore/service-kit';
import { z } from 'zod';

export const coreApiEnv = baseServiceEnv.extend({
  SERVICE_NAME: z.literal('core-api').default('core-api'),
  PORT: z.coerce.number().int().min(0).max(65_535).default(4000),
  INTERNAL_PORT: z.coerce.number().int().min(0).max(65_535).default(4100),
  CORE_DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// URL'),
  BILLING_INTERNAL_URL: z.url(),
  /** Used by Better Auth from Phase 3 (P3-1); when set it must be ≥ 32 characters (SECURITY §3.5). */
  BETTER_AUTH_SECRET: z.union([z.string().min(32, 'must be at least 32 characters'), z.literal('')]).optional(),
});

export type CoreApiConfig = z.infer<typeof coreApiEnv>;

export const loadCoreApiConfig = (env: NodeJS.ProcessEnv = process.env): CoreApiConfig => loadConfig(coreApiEnv, env);
