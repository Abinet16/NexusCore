/**
 * Better Auth instance (AUTHORIZATION §1.2 — binding semantics, option names verified against the pinned
 * better-auth 1.7.29 types):
 *
 *   * identity only: email + password, email verification (required, sent on sign-up, auto sign-in after
 *     verification), password reset; no organization/admin/access plugins (ADR-0004);
 *   * Prisma adapter on our `users/sessions/accounts/verifications` tables, `generateId: false` → ids from
 *     the schema's `uuid(7)` defaults;
 *   * sessions: DB rows are authoritative (`storeSessionInDatabase`), Redis secondary storage is the lookup
 *     cache + rate-limit store, cookie cache OFF → sign-out / revoke / disable take effect on the next request;
 *   * additional user fields `platformRole`, `disabledAt` (`input: false`);
 *   * disabled users can not create sessions (session.create.before hook);
 *   * every ended session publishes `sess:revoked:{sha256(token)}`; revoke-all bumps `user:ver:{userId}`;
 *   * `platform.signup_enabled=false` rejects `POST /sign-up/email` with 403 `SIGNUP_DISABLED`, except for an
 *     email holding a pending, unexpired invitation (sign up → accept, PRD MEM-4); existing users sign in normally;
 *   * verification / reset emails are enqueued through the transactional outbox (P3-2);
 *   * TOTP two-factor (P11-4, `twoFactor` plugin): secret + backup codes encrypted at rest, sign-in challenge,
 *     built-in per-challenge attempt budget, account lock-out and a 3-per-10-seconds limit on `/two-factor/*`;
 *     "trust this device" is disabled (the flag is forced off), disabling requires password AND a current code,
 *     enabling revokes the account's other sessions, events are audited and `user:ver` is bumped;
 *   * breached-password check (HIBP range API, fail-open) on sign-up / change / reset.
 */
import { createHash } from 'node:crypto';

import type { Provider } from '@nestjs/common';
import { EMAIL_TEMPLATES, REDIS_KEYS } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import {
  AppException,
  FixedWindowRateLimiter,
  LOGGER,
  REDIS_CLIENT,
  type Redis,
  SERVICE_CONFIG,
} from '@nexuscore/service-kit';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { twoFactor } from 'better-auth/plugins';

import type { CoreApiConfig } from '../../../config/core-api.config.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { createCoreSystemClient } from '../../../database/tenant-client.js';
import { enqueueEmail } from '../../notifications/application/email-requests.js';
import { SessionRevocationService } from '../application/session-revocation.service.js';
import { TwoFactorAuditService } from '../application/two-factor-audit.service.js';
import type { BreachedPasswordChecker } from '../domain/breached-password.js';
import { TwoFactorRepository } from './two-factor.repository.js';

export const BETTER_AUTH = Symbol.for('nexuscore.core-api.better-auth');

/** Seconds a verification / reset link stays valid (Better Auth defaults, surfaced in the emails). */
export const EMAIL_VERIFICATION_TTL_SECONDS = 60 * 60;
export const RESET_PASSWORD_TTL_SECONDS = 60 * 60;

export const SESSION_EXPIRES_IN_SECONDS = 60 * 60 * 24 * 7;
export const SESSION_UPDATE_AGE_SECONDS = 60 * 60 * 24;

export const BREACHED_PASSWORD_CHECKER = Symbol.for('nexuscore.core-api.breached-password-checker');

/** Seconds a sign-in 2FA challenge (cookie + verification row) stays valid. */
export const TWO_FACTOR_CHALLENGE_TTL_SECONDS = 600;

export interface BetterAuthDeps {
  config: CoreApiConfig;
  prisma: PrismaService;
  redis: Redis;
  logger: Logger;
  revocation: SessionRevocationService;
  breached: BreachedPasswordChecker;
  twoFactorAudit: TwoFactorAuditService;
  twoFactors: TwoFactorRepository;
}

/** Endpoints whose request carries a NEW password → body field (breached-password check). */
const PASSWORD_FIELD_BY_PATH: Readonly<Record<string, string>> = {
  '/sign-up/email': 'password',
  '/change-password': 'newPassword',
  '/reset-password': 'newPassword',
};
/** Sign-in second-step endpoints: the "trust this device" shortcut is never honoured. */
const SECOND_STEP_PATHS = new Set(['/two-factor/verify-totp', '/two-factor/verify-backup-code']);

export const SIGNIN_EMAIL_WINDOW_SECONDS = 15 * 60;

/**
 * Per-e-mail sign-in throttle (R-4) on top of Better Auth's per-IP limit. The key is a hash, so no address is stored in
 * Redis. Every attempt counts (also successful ones: a person signs in far less than 10 times in 15 minutes). Fails
 * open on Redis errors: the per-IP limit still applies and a Redis outage must not lock everyone out.
 */
async function throttleSignInByEmail(limiter: FixedWindowRateLimiter, limit: number, body: unknown): Promise<void> {
  const email = (body as { email?: unknown } | null)?.email;
  if (typeof email !== 'string' || !email.trim()) return;
  const client = createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
  try {
    await limiter.consume('signin-email', client, limit, {
      windowSeconds: SIGNIN_EMAIL_WINDOW_SECONDS,
      failOpen: true,
    });
  } catch (error) {
    if (!(error instanceof AppException)) throw error;
    throw APIError.fromStatus('TOO_MANY_REQUESTS', {
      message: 'Too many sign-in attempts for this account. Try again later.',
      code: 'RATE_LIMITED',
    });
  }
}

/** Redis-backed Better Auth secondary storage; keys are namespaced `ba:*` (REDIS_KEYS.betterAuth). */
export function redisSecondaryStorage(redis: Redis) {
  const key = REDIS_KEYS.betterAuth;
  return {
    get: (k: string) => redis.get(key(k)),
    getAndDelete: (k: string) => redis.getdel(key(k)),
    increment: async (k: string, ttl: number) => {
      const value = await redis.incr(key(k));
      if (value === 1) await redis.expire(key(k), ttl);
      return value;
    },
    set: async (k: string, value: string, ttl?: number) => {
      if (ttl && ttl > 0) await redis.set(key(k), value, 'EX', Math.ceil(ttl));
      else await redis.set(key(k), value);
    },
    delete: async (k: string) => {
      await redis.del(key(k));
    },
  };
}

/** Platform setting `platform.signup_enabled` (default true); invitees may always register. */
async function assertSignupAllowed(prisma: PrismaService, body: unknown): Promise<void> {
  const setting = await prisma.platformSetting.findUnique({
    where: { key: 'platform.signup_enabled' },
    select: { value: true },
  });
  if (setting?.value !== false) return;
  const email =
    typeof (body as { email?: unknown } | null)?.email === 'string' ? (body as { email: string }).email : '';
  if (email) {
    // pre-auth lookup across all organizations: RLS bypass (MULTI-TENANCY §8.3)
    const invited = await createCoreSystemClient(prisma).invitation.findFirst({
      where: { email: email.trim().toLowerCase(), status: 'PENDING', expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    if (invited) return;
  }
  throw APIError.fromStatus('FORBIDDEN', {
    message: 'Sign-up is currently disabled.',
    code: 'SIGNUP_DISABLED',
  });
}

export function createBetterAuth({
  config,
  prisma,
  redis,
  logger,
  revocation,
  breached,
  twoFactorAudit,
  twoFactors,
}: BetterAuthDeps) {
  const signInLimiter = new FixedWindowRateLimiter(redis);
  const auth = betterAuth({
    appName: 'NexusCore',
    baseURL: config.BETTER_AUTH_URL,
    basePath: '/api/auth',
    secret: config.BETTER_AUTH_SECRET,
    trustedOrigins: [config.APP_URL],
    database: prismaAdapter(prisma, { provider: 'postgresql' }),
    secondaryStorage: redisSecondaryStorage(redis),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: RESET_PASSWORD_TTL_SECONDS,
      // SECURITY §3.1: a password reset ends every other session.
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        await enqueueEmail(
          prisma,
          {
            to: user.email,
            template: EMAIL_TEMPLATES.RESET_PASSWORD,
            data: { name: user.name, url, expiresInMinutes: RESET_PASSWORD_TTL_SECONDS / 60 },
          },
          { aggregate: { type: 'user', id: user.id } },
        );
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: false,
      autoSignInAfterVerification: true,
      expiresIn: EMAIL_VERIFICATION_TTL_SECONDS,
      sendVerificationEmail: async ({ user, url }) => {
        await enqueueEmail(
          prisma,
          {
            to: user.email,
            template: EMAIL_TEMPLATES.VERIFY_EMAIL,
            data: { name: user.name, url, expiresInMinutes: EMAIL_VERIFICATION_TTL_SECONDS / 60 },
          },
          { aggregate: { type: 'user', id: user.id } },
        );
      },
    },
    user: {
      additionalFields: {
        platformRole: { type: 'string', input: false, required: false, defaultValue: 'USER' },
        disabledAt: { type: 'date', input: false, required: false },
      },
    },
    session: {
      expiresIn: SESSION_EXPIRES_IN_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      storeSessionInDatabase: true,
      cookieCache: { enabled: false },
    },
    plugins: [
      twoFactor({
        issuer: 'NexusCore',
        twoFactorCookieMaxAge: TWO_FACTOR_CHALLENGE_TTL_SECONDS,
        totpOptions: { digits: 6, period: 30 },
        // backup codes: 10 single-use codes, AES-GCM encrypted at rest (the plugin compares plaintext codes
        // after decryption, so one-way hashing is not possible without forking it)
        backupCodeOptions: { amount: 10, length: 10, storeBackupCodes: 'encrypted' },
      }),
    ],
    rateLimit: { enabled: config.AUTH_RATE_LIMIT_ENABLED, storage: 'secondary-storage' },
    advanced: {
      database: { generateId: false },
      useSecureCookies: config.AUTH_SECURE_COOKIES,
      ipAddress: {
        ipAddressHeaders: ['x-forwarded-for'],
        ...(config.AUTH_TRUSTED_PROXIES.length ? { trustedProxies: config.AUTH_TRUSTED_PROXIES } : {}),
      },
    },
    telemetry: { enabled: false },
    logger: {
      level: 'warn',
      log: (level, message, ...args) => {
        const method = level === 'error' ? 'error' : level === 'warn' ? 'warn' : level === 'debug' ? 'debug' : 'info';
        logger[method]({ component: 'better-auth', args: args.length ? args.map(String) : undefined }, message);
      },
    },
    databaseHooks: {
      user: {
        update: {
          // 2FA flag flips only inside the plugin's enable (verify-totp) / disable endpoints (P11-4)
          after: async (user, context) => {
            const path = context?.path;
            if (path !== '/two-factor/verify-totp' && path !== '/two-factor/disable') return;
            const userId = (user as { id: string }).id;
            const enabled = (user as { twoFactorEnabled?: boolean }).twoFactorEnabled === true;
            await revocation.bumpUserVersion(userId); // billing-service caches principals per user version
            if (path === '/two-factor/disable' && !enabled) {
              await twoFactorAudit.record(userId, 'user.two_factor_disabled');
              return;
            }
            if (path === '/two-factor/verify-totp' && enabled) {
              // sessions that predate the enrollment never proved possession of the second factor: end them,
              // keep the one that is enrolling (the plugin swaps its token right after this hook)
              try {
                const current = context ? await getSessionFromCtx(context).catch(() => null) : null;
                const ctx = await auth.$context;
                const sessions = await ctx.internalAdapter.listSessions(userId);
                for (const session of sessions)
                  if (session.token !== current?.session.token) await ctx.internalAdapter.deleteSession(session.token);
              } catch (error) {
                logger.error({ err: error, userId }, 'failed to end other sessions after 2FA enrollment');
              }
              await twoFactorAudit.record(userId, 'user.two_factor_enabled', { method: 'totp' });
            }
          },
        },
      },
      session: {
        create: {
          // Disabled accounts can not sign in (AUTHORIZATION §1.2 `rejectDisabledUsers`).
          before: async (session) => {
            const user = await prisma.user.findUnique({
              where: { id: session.userId },
              select: { disabledAt: true },
            });
            if (!user || user.disabledAt)
              throw APIError.fromStatus('FORBIDDEN', {
                message: 'This account has been disabled.',
                code: 'ACCOUNT_DISABLED',
              });
          },
        },
        delete: {
          after: async (session) => {
            await revocation.sessionEnded(session.token);
          },
        },
      },
    },
    hooks: {
      // SECURITY §3.1: changing the password always revokes the other sessions.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/sign-up/email') await assertSignupAllowed(prisma, ctx.body);
        if (ctx.path === '/sign-in/email' && config.AUTH_RATE_LIMIT_ENABLED)
          await throttleSignInByEmail(signInLimiter, config.AUTH_SIGNIN_EMAIL_RATE_LIMIT, ctx.body);
        const body = ctx.body && typeof ctx.body === 'object' ? (ctx.body as Record<string, unknown>) : null;
        const passwordField = PASSWORD_FIELD_BY_PATH[ctx.path];
        if (
          passwordField &&
          typeof body?.[passwordField] === 'string' &&
          (await breached.isBreached(body[passwordField]))
        )
          throw APIError.fromStatus('BAD_REQUEST', {
            message: 'This password appears in known data breaches. Please choose a different password.',
            code: 'PASSWORD_COMPROMISED',
          });
        if (ctx.path === '/change-password' && body) {
          return { context: { body: { ...body, revokeOtherSessions: true } } };
        }
        if (SECOND_STEP_PATHS.has(ctx.path) && body?.trustDevice !== undefined) {
          // the returned body is merged into the request, so the flag is forced off rather than removed
          return { context: { body: { ...body, trustDevice: false } } };
        }
        if (ctx.path === '/two-factor/disable') await requireCodeToDisable(ctx);
        return undefined;
      }),
      // "Revoke all sessions" invalidates every cached principal of the user in other services.
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.context.returned instanceof APIError) return; // failed requests change nothing
        if (ctx.path === '/revoke-sessions') {
          const userId = ctx.context.session?.user.id;
          if (userId) await revocation.bumpUserVersion(userId);
        }
        if (ctx.path === '/two-factor/enable') {
          const userId = ctx.context.session?.user.id;
          if (userId) await twoFactorAudit.record(userId, 'user.two_factor_enrollment_started');
        }
        if (ctx.path === '/two-factor/generate-backup-codes') {
          const userId = ctx.context.session?.user.id;
          if (userId) await twoFactorAudit.record(userId, 'user.two_factor_backup_codes_regenerated');
        }
        if (ctx.path === '/two-factor/verify-backup-code') {
          const userId = ctx.context.newSession?.user.id ?? ctx.context.session?.user.id;
          if (userId) await twoFactorAudit.record(userId, 'user.two_factor_backup_code_used');
        }
      }),
    },
  });

  /**
   * Disabling 2FA needs the password (plugin) AND a current factor: a TOTP code, or an unused backup code.
   * A pending (unverified) enrollment can be cancelled with the password alone.
   */
  async function requireCodeToDisable(ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]) {
    const session = await getSessionFromCtx(ctx).catch(() => null);
    if (!session || !(await twoFactors.isEnabled(session.user.id))) return;
    const code = (ctx.body as { code?: unknown } | null)?.code;
    if (typeof code !== 'string' || !code.trim())
      throw APIError.fromStatus('BAD_REQUEST', {
        message: 'Enter a current authentication code or a backup code to disable two-factor authentication.',
        code: 'TWO_FACTOR_CODE_REQUIRED',
      });
    const trimmed = code.trim();
    if (trimmed.includes('-'))
      await auth.api.verifyBackupCode({ headers: ctx.headers, body: { code: trimmed, disableSession: true } });
    else await auth.api.verifyTOTP({ headers: ctx.headers, body: { code: trimmed } });
  }

  return auth;
}

export type BetterAuthInstance = ReturnType<typeof createBetterAuth>;

/** Nest provider of {@link BETTER_AUTH} (kept here: only adapters/repositories may inject PrismaService). */
export const betterAuthProvider: Provider = {
  provide: BETTER_AUTH,
  inject: [
    SERVICE_CONFIG,
    PrismaService,
    REDIS_CLIENT,
    LOGGER,
    SessionRevocationService,
    BREACHED_PASSWORD_CHECKER,
    TwoFactorAuditService,
    TwoFactorRepository,
  ],
  useFactory: (
    config: CoreApiConfig,
    prisma: PrismaService,
    redis: Redis,
    logger: Logger,
    revocation: SessionRevocationService,
    breached: BreachedPasswordChecker,
    twoFactorAudit: TwoFactorAuditService,
    twoFactors: TwoFactorRepository,
  ) => createBetterAuth({ config, prisma, redis, logger, revocation, breached, twoFactorAudit, twoFactors }),
};
