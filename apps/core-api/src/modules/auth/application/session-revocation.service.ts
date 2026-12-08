/**
 * Cross-service revocation markers (AUTHORIZATION §7, §10) written by core-api right after the change:
 *   * a session ends (sign-out, revoke, password reset, user disable) → `SET sess:revoked:{sha256(token)} 1 EX 120`
 *   * all of a user's sessions end / user disabled / platform role changed → `INCR user:ver:{userId}`
 * billing-service reads both on every request, so its cached principals die immediately.
 */
import { Inject, Injectable } from '@nestjs/common';
import { CACHE_TTL_SECONDS, REDIS_KEYS } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import { hashSessionToken, LOGGER, REDIS_CLIENT, type Redis } from '@nexuscore/service-kit';

@Injectable()
export class SessionRevocationService {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Marks one session (by raw token) as revoked for other services. Never throws. */
  async sessionEnded(token: string): Promise<void> {
    const key = REDIS_KEYS.revokedSession(hashSessionToken(token));
    try {
      await this.redis.set(key, '1', 'EX', CACHE_TTL_SECONDS.revokedSession);
    } catch (error) {
      this.logger.error({ err: error }, 'failed to publish session revocation marker');
    }
  }

  /** Current `user:ver:{userId}` (0 when never bumped). Throws when Redis is unavailable (fail closed). */
  async userVersion(userId: string): Promise<number> {
    const raw = await this.redis.get(REDIS_KEYS.userVersion(userId));
    return raw ? Number(raw) : 0;
  }

  /** Bumps the user's version (invalidates every cached principal of the user). Returns the new value. */
  async bumpUserVersion(userId: string): Promise<number | null> {
    try {
      return await this.redis.incr(REDIS_KEYS.userVersion(userId));
    } catch (error) {
      this.logger.error({ err: error, userId }, 'failed to bump user version');
      return null;
    }
  }
}
