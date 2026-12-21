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
 *   * verification / reset emails are enqueued through the transactional outbox (P3-2).
 */
import type { Provider } from '@nestjs/common';
import { EMAIL_TEMPLATES, REDIS_KEYS } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import { LOGGER, REDIS_CLIENT, type Redis, SERVICE_CONFIG } from '@nexuscore/service-kit';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { APIError, createAuthMiddleware } from 'better-auth/api';

import type { CoreApiConfig } from '../../../config/core-api.config.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { createCoreSystemClient } from '../../../database/tenant-client.js';
import { enqueueEmail } from '../../notifications/application/email-requests.js';
import { SessionRevocationService } from '../application/session-revocation.service.js';

export const BETTER_AUTH = Symbol.for('nexuscore.core-api.better-auth');

/** Seconds a verification / reset link stays valid (Better Auth defaults, surfaced in the emails). */
export const EMAIL_VERIFICATION_TTL_SECONDS = 60 * 60;
export const RESET_PASSWORD_TTL_SECONDS = 60 * 60;

export const SESSION_EXPIRES_IN_SECONDS = 60 * 60 * 24 * 7;
export const SESSION_UPDATE_AGE_SECONDS = 60 * 60 * 24;

export interface BetterAuthDeps {
  config: CoreApiConfig;
  prisma: PrismaService;
  redis: Redis;
  logger: Logger;
  revocation: SessionRevocationService;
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

export function createBetterAuth({ config, prisma, redis, logger, revocation }: BetterAuthDeps) {
  return betterAuth({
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
        if (ctx.path === '/change-password' && ctx.body && typeof ctx.body === 'object') {
          return { context: { body: { ...(ctx.body as Record<string, unknown>), revokeOtherSessions: true } } };
        }
        return undefined;
      }),
      // "Revoke all sessions" invalidates every cached principal of the user in other services.
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/revoke-sessions') return;
        const userId = ctx.context.session?.user.id;
        if (userId) await revocation.bumpUserVersion(userId);
      }),
    },
  });
}

export type BetterAuthInstance = ReturnType<typeof createBetterAuth>;

/** Nest provider of {@link BETTER_AUTH} (kept here: only adapters/repositories may inject PrismaService). */
export const betterAuthProvider: Provider = {
  provide: BETTER_AUTH,
  inject: [SERVICE_CONFIG, PrismaService, REDIS_CLIENT, LOGGER, SessionRevocationService],
  useFactory: (
    config: CoreApiConfig,
    prisma: PrismaService,
    redis: Redis,
    logger: Logger,
    revocation: SessionRevocationService,
  ) => createBetterAuth({ config, prisma, redis, logger, revocation }),
};
