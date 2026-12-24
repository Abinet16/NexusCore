/** core-api configuration (ARCHITECTURE §12), validated at boot. */
import { baseServiceEnv, loadConfig } from '@nexuscore/service-kit';
import { z } from 'zod';

const optionalBoolean = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => (v === undefined || v === '' ? undefined : v === 'true' || v === '1'));

export const coreApiEnv = baseServiceEnv
  .extend({
    SERVICE_NAME: z.literal('core-api').default('core-api'),
    PORT: z.coerce.number().int().min(0).max(65_535).default(4000),
    INTERNAL_PORT: z.coerce.number().int().min(0).max(65_535).default(4100),
    CORE_DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// URL'),
    BILLING_INTERNAL_URL: z.url(),
    /** Better Auth signing/encryption secret (SECURITY §3.5): ≥ 32 characters, core-api only. */
    BETTER_AUTH_SECRET: z.string().min(32, 'must be at least 32 characters (e.g. `openssl rand -base64 32`)'),
    /**
     * Public origin Better Auth builds links with (verification/reset URLs) — the web app, which
     * rewrites `/api/auth/**` to core-api (AUTHORIZATION §1.2). Default: APP_URL.
     */
    BETTER_AUTH_URL: z.url().optional(),
    /**
     * `Secure` + `__Secure-` session cookies. Default: on, except for a plain-http APP_URL outside
     * production (local dev). Always on in production.
     */
    AUTH_SECURE_COOKIES: optionalBoolean,
    /** Local directory of audit export CSV files (same value as the worker's AUDIT_EXPORT_DIR). */
    AUDIT_EXPORT_DIR: z.string().min(1).default('./var/audit-exports'),
    /** Sync bundled module manifests into the registry on boot (PLUGIN-ARCHITECTURE §3). Invalid manifests fail boot outside production, are skipped + logged in production. */
    MODULE_REGISTRY_SYNC_ENABLED: optionalBoolean,
    /** Invitation lifetime in days (`invitations.ttl_days`, AUTHORIZATION §1.4). */
    INVITATION_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
    /** Fixed-window limit of GET /public/invitations/:token per client address and minute. */
    INVITATION_PREVIEW_RATE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(30),
    /**
     * Sign-in attempts per e-mail address within 15 minutes, across all client addresses (SECURITY §3.1, R-4: credential
     * stuffing against one account from many IPs). Applies only while AUTH_RATE_LIMIT_ENABLED.
     */
    AUTH_SIGNIN_EMAIL_RATE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(10),
    /** Better Auth rate limiting on Redis (SECURITY §3.1). Default on; integration tests may turn it off. */
    AUTH_RATE_LIMIT_ENABLED: optionalBoolean,
    /**
     * Breached-password check (P11-4, SECURITY §3.1): k-anonymity range query against Have I Been Pwned on
     * sign-up, password change and reset. `on` | `off`; default `on` everywhere except NODE_ENV=test. Fails open
     * (logged, `auth_breached_password_check_unavailable`) when the range API is slow or down.
     */
    AUTH_BREACHED_PASSWORD_CHECK: z.enum(['on', 'off']).optional(),
    /** Timeout of one range lookup in ms (fail-open afterwards). */
    AUTH_BREACHED_PASSWORD_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(2000),
    /**
     * Comma-separated CIDRs of proxies in front of core-api (ingress, web). The client IP used for rate
     * limiting is the right-most `X-Forwarded-For` entry not in this list; without it only a single-entry
     * `X-Forwarded-For` (e.g. set by the web rewrite) is trusted.
     */
    AUTH_TRUSTED_PROXIES: z
      .string()
      .optional()
      .transform((v) =>
        (v ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ),
  })
  .transform((env) => {
    const httpApp = env.APP_URL.startsWith('http://');
    const secureCookies = env.NODE_ENV === 'production' ? true : (env.AUTH_SECURE_COOKIES ?? !httpApp);
    return {
      ...env,
      BETTER_AUTH_URL: env.BETTER_AUTH_URL ?? env.APP_URL,
      AUTH_SECURE_COOKIES: secureCookies,
      AUTH_RATE_LIMIT_ENABLED: env.AUTH_RATE_LIMIT_ENABLED ?? true,
      AUTH_BREACHED_PASSWORD_CHECK: env.AUTH_BREACHED_PASSWORD_CHECK ?? (env.NODE_ENV === 'test' ? 'off' : 'on'),
      MODULE_REGISTRY_SYNC_ENABLED: env.MODULE_REGISTRY_SYNC_ENABLED ?? true,
    };
  });

export type CoreApiConfig = z.infer<typeof coreApiEnv>;

export const loadCoreApiConfig = (env: NodeJS.ProcessEnv = process.env): CoreApiConfig => loadConfig(coreApiEnv, env);
