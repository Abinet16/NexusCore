/**
 * Server-side identity operations that must go through Better Auth's internal adapter (so the Redis
 * session cache stays coherent with the `sessions` table) — used by Users/admin flows.
 */
import { Inject, Injectable } from '@nestjs/common';
import type { IncomingHttpHeaders } from 'node:http';
import { fromNodeHeaders } from 'better-auth/node';

import { BETTER_AUTH, type BetterAuthInstance } from '../infrastructure/better-auth.adapter.js';
import { SessionRevocationService } from './session-revocation.service.js';

export interface ResolvedSession {
  session: { id: string; token: string; userId: string; expiresAt: Date };
  user: {
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
    image?: string | null;
    platformRole?: unknown;
    disabledAt?: unknown;
  };
}

@Injectable()
export class IdentityService {
  constructor(
    @Inject(BETTER_AUTH) private readonly auth: BetterAuthInstance,
    private readonly revocation: SessionRevocationService,
  ) {}

  /** Validates the request's session cookie (DB-authoritative, Redis-cached; no sliding refresh here). */
  async resolveSession(headers: IncomingHttpHeaders): Promise<ResolvedSession | null> {
    const result = await this.auth.api.getSession({
      headers: fromNodeHeaders(headers),
      query: { disableRefresh: true },
    });
    return (result as ResolvedSession | null) ?? null;
  }

  /**
   * Ends every session of a user (DB rows + Redis cache; each ended session publishes its
   * `sess:revoked` marker) and bumps `user:ver:{userId}`.
   */
  async revokeAllSessions(userId: string): Promise<void> {
    const ctx = await this.auth.$context;
    await ctx.internalAdapter.deleteUserSessions(userId);
    await this.revocation.bumpUserVersion(userId);
  }

  /** Re-reads the user into Better Auth's cached sessions after a direct profile update. */
  async refreshCachedUser(userId: string, name: string): Promise<void> {
    const ctx = await this.auth.$context;
    await ctx.internalAdapter.updateUser(userId, { name });
  }
}
