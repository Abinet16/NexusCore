/**
 * Principal resolution for billing-service (AUTHORIZATION §10, MULTI-TENANCY §9). billing never runs Better
 * Auth and never reads `core`; it asks core-api and caches the answer briefly:
 *
 *   1. session token from the Better Auth cookie → tokenHash = sha256(token); no cookie → 401
 *   2. MGET authz:ver:{orgId}, user:ver:{userId}, sess:revoked:{tokenHash}   (userId from bctx:uid:{tokenHash})
 *      revoked marker → 401
 *   3. cache bctx:v1:{tokenHash}:{orgId}:{authzVer}:{userVer} (60 s, never beyond nextExpiry)
 *   4. miss → POST core /internal/v1/authz/resolve (service token, scope authz:resolve, 500 ms, breaker)
 *   5. core unreachable and no cached principal → 503 DEPENDENCY_UNAVAILABLE (fail closed)
 *
 * Every RBAC / membership change in core bumps `authz:ver`, user-level changes bump `user:ver`, ended
 * sessions set `sess:revoked` — so a cached principal is never reused after a change.
 */
import { Inject, Injectable } from '@nestjs/common';
import { CACHE_TTL_SECONDS, INTERNAL_SCOPES, REDIS_KEYS, type ResolvePrincipalResponse } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import {
  AppException,
  hashSessionToken,
  InternalCallError,
  type InternalHttpClient,
  LOGGER,
  permissionSetTtlSeconds,
  REDIS_CLIENT,
  type Redis,
  sessionTokenFromCookieHeader,
} from '@nexuscore/service-kit';

import { CORE_INTERNAL_CLIENT } from '../../../internal/internal.module.js';

export type AuthenticatedPrincipal = Extract<ResolvePrincipalResponse, { authenticated: true }>;

/** Key segment used when a request resolves without an organization. */
const NO_ORG = '-';
/** The tokenHash → userId hint lives as long as a session can (7 days). */
const USER_HINT_TTL_SECONDS = 7 * 24 * 3600;

const unauthenticated = () => new AppException('UNAUTHENTICATED', 'Authentication is required.');
const unavailable = (cause: unknown) =>
  new AppException('DEPENDENCY_UNAVAILABLE', 'A required service is temporarily unavailable.', {
    meta: { dependency: 'core-api' },
    cause,
  });

@Injectable()
export class PrincipalService {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(CORE_INTERNAL_CLIENT) private readonly core: InternalHttpClient,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async resolve(cookieHeader: string | undefined, organizationId?: string): Promise<AuthenticatedPrincipal> {
    const token = sessionTokenFromCookieHeader(cookieHeader);
    if (!token || !cookieHeader) throw unauthenticated();
    const tokenHash = hashSessionToken(token);

    let versions: { authzVer: string; userVer: string | null; revoked: boolean; userId: string | null };
    try {
      versions = await this.readVersions(tokenHash, organizationId);
    } catch (error) {
      // without the version keys a cached principal cannot be proven fresh → fail closed
      throw unavailable(error);
    }
    if (versions.revoked) throw unauthenticated();

    if (versions.userId && versions.userVer !== null) {
      const cached = await this.readCache(
        this.cacheKey(tokenHash, organizationId, versions.authzVer, versions.userVer),
      );
      if (cached) return cached;
    }

    let response: ResolvePrincipalResponse;
    try {
      response = await this.core.post<ResolvePrincipalResponse>(
        '/authz/resolve',
        { cookieHeader, ...(organizationId !== undefined ? { organizationId } : {}) },
        [INTERNAL_SCOPES.AUTHZ_RESOLVE],
        { idempotent: true },
      );
    } catch (error) {
      if (error instanceof InternalCallError) {
        this.logger.error({ err: error }, 'core-api refused authz/resolve');
        throw unavailable(error);
      }
      throw error; // AppException 503 DEPENDENCY_UNAVAILABLE from the client (timeout, 5xx, breaker)
    }
    if (!response.authenticated) throw unauthenticated();

    const userVer =
      versions.userId === response.user.id && versions.userVer !== null
        ? versions.userVer
        : String(response.userVersion);
    await this.writeCache(tokenHash, organizationId, versions.authzVer, userVer, response);
    return response;
  }

  private async readVersions(tokenHash: string, organizationId?: string) {
    const userId = await this.redis.get(REDIS_KEYS.billingPrincipalUser(tokenHash));
    const keys = [
      organizationId ? REDIS_KEYS.authzVersion(organizationId) : REDIS_KEYS.authzVersion(NO_ORG),
      userId ? REDIS_KEYS.userVersion(userId) : REDIS_KEYS.userVersion(NO_ORG),
      REDIS_KEYS.revokedSession(tokenHash),
    ];
    const [authzVer, userVer, revoked] = await this.redis.mget(...keys);
    return {
      authzVer: organizationId ? (authzVer ?? '0') : '0',
      userVer: userId ? (userVer ?? '0') : null,
      revoked: revoked !== null,
      userId,
    };
  }

  private cacheKey(tokenHash: string, organizationId: string | undefined, authzVer: string, userVer: string) {
    return REDIS_KEYS.billingPrincipal(tokenHash, organizationId ?? NO_ORG, Number(authzVer), Number(userVer));
  }

  private async readCache(key: string): Promise<AuthenticatedPrincipal | null> {
    try {
      const raw = await this.redis.get(key);
      return raw ? (JSON.parse(raw) as AuthenticatedPrincipal) : null;
    } catch (error) {
      this.logger.warn({ err: error }, 'principal cache read failed');
      return null;
    }
  }

  private async writeCache(
    tokenHash: string,
    organizationId: string | undefined,
    authzVer: string,
    userVer: string,
    response: AuthenticatedPrincipal,
  ): Promise<void> {
    const permissions = response.organization?.permissions;
    const ttl = permissions
      ? permissionSetTtlSeconds(permissions, CACHE_TTL_SECONDS.billingPrincipal)
      : CACHE_TTL_SECONDS.billingPrincipal;
    try {
      await this.redis
        .multi()
        .set(REDIS_KEYS.billingPrincipalUser(tokenHash), response.user.id, 'EX', USER_HINT_TTL_SECONDS)
        .set(this.cacheKey(tokenHash, organizationId, authzVer, userVer), JSON.stringify(response), 'EX', ttl)
        .exec();
    } catch (error) {
      this.logger.warn({ err: error }, 'principal cache write failed');
    }
  }
}
