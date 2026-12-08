/**
 * SessionGuard (AUTHORIZATION §1.3) — global and default-deny: every route requires a valid Better Auth
 * session unless it (or its controller) is `@Public()`.
 *   no / invalid / expired / revoked session → 401 UNAUTHENTICATED
 *   user disabled → sessions deleted, 401
 *   `@RequireVerifiedEmail()` and email not verified → 403 EMAIL_NOT_VERIFIED
 */
import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PlatformRole } from '@nexuscore/db-core';
import { AppException, hashSessionToken, IS_PUBLIC_KEY, RequestContext } from '@nexuscore/service-kit';

import { IdentityService } from '../application/identity.service.js';
import type { AppRequest } from '../auth.types.js';
import { REQUIRE_VERIFIED_EMAIL_KEY } from '../decorators.js';

const PLATFORM_ROLES: readonly PlatformRole[] = ['USER', 'PLATFORM_SUPPORT', 'PLATFORM_ADMIN'];

const unauthenticated = () => new AppException('UNAUTHENTICATED', 'Authentication is required.');

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly identity: IdentityService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const req = context.switchToHttp().getRequest<AppRequest>();
    const resolved = await this.identity.resolveSession(req.headers);
    if (!resolved) throw unauthenticated();
    const { session, user } = resolved;

    if (user.disabledAt) {
      await this.identity.revokeAllSessions(user.id);
      throw unauthenticated();
    }

    const platformRole = PLATFORM_ROLES.includes(user.platformRole as PlatformRole)
      ? (user.platformRole as PlatformRole)
      : 'USER';
    req.principal = {
      userId: user.id,
      email: user.email,
      name: user.name,
      emailVerified: user.emailVerified,
      platformRole,
      sessionId: session.id,
      sessionTokenHash: hashSessionToken(session.token),
    };
    RequestContext.set('userId', user.id);

    if (this.reflector.getAllAndOverride<boolean>(REQUIRE_VERIFIED_EMAIL_KEY, targets) && !user.emailVerified)
      throw new AppException('EMAIL_NOT_VERIFIED', 'Verify your email address to continue.');
    return true;
  }
}
