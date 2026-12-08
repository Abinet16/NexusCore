import { Global, Module } from '@nestjs/common';

import { IdentityService } from './application/identity.service.js';
import { SessionRevocationService } from './application/session-revocation.service.js';
import { AuthController } from './controllers/auth.controller.js';
import { SessionGuard } from './guards/session.guard.js';
import { BETTER_AUTH, betterAuthProvider } from './infrastructure/better-auth.adapter.js';

/** AuthModule (P3-1): Better Auth at /api/auth/*, SessionGuard, revocation markers. */
@Global()
@Module({
  controllers: [AuthController],
  providers: [SessionRevocationService, betterAuthProvider, IdentityService, SessionGuard],
  exports: [BETTER_AUTH, IdentityService, SessionRevocationService, SessionGuard],
})
export class AuthModule {}
