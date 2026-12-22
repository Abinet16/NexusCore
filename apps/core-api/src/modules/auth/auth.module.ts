import { Global, Module } from '@nestjs/common';
import { LOGGER, SERVICE_CONFIG } from '@nexuscore/service-kit';
import type { Logger } from '@nexuscore/observability';

import type { CoreApiConfig } from '../../config/core-api.config.js';
import { IdentityService } from './application/identity.service.js';
import { SessionRevocationService } from './application/session-revocation.service.js';
import { TwoFactorAuditService } from './application/two-factor-audit.service.js';
import { TwoFactorPolicyService } from './application/two-factor-policy.service.js';
import { AuthController } from './controllers/auth.controller.js';
import { createBreachedPasswordChecker } from './domain/breached-password.js';
import { SessionGuard } from './guards/session.guard.js';
import { BETTER_AUTH, BREACHED_PASSWORD_CHECKER, betterAuthProvider } from './infrastructure/better-auth.adapter.js';
import { TwoFactorRepository } from './infrastructure/two-factor.repository.js';

/** `fetch` used by the breached-password check (a test seam: overridden with a mock, never the network). */
export const BREACHED_PASSWORD_FETCH = Symbol.for('nexuscore.core-api.breached-password-fetch');

/** AuthModule (P3-1, P11-4): Better Auth at /api/auth/*, SessionGuard, revocation markers, 2FA policy. */
@Global()
@Module({
  controllers: [AuthController],
  providers: [
    SessionRevocationService,
    TwoFactorRepository,
    TwoFactorPolicyService,
    TwoFactorAuditService,
    { provide: BREACHED_PASSWORD_FETCH, useValue: (...args: Parameters<typeof fetch>) => fetch(...args) },
    {
      provide: BREACHED_PASSWORD_CHECKER,
      inject: [SERVICE_CONFIG, LOGGER, BREACHED_PASSWORD_FETCH],
      useFactory: (config: CoreApiConfig, logger: Logger, fetchImpl: typeof fetch) =>
        createBreachedPasswordChecker({
          enabled: config.AUTH_BREACHED_PASSWORD_CHECK === 'on',
          timeoutMs: config.AUTH_BREACHED_PASSWORD_TIMEOUT_MS,
          fetchImpl,
          logger,
        }),
    },
    betterAuthProvider,
    IdentityService,
    SessionGuard,
  ],
  exports: [BETTER_AUTH, IdentityService, SessionRevocationService, SessionGuard, TwoFactorPolicyService],
})
export class AuthModule {}
