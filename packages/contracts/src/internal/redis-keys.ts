/**
 * Shared Redis key conventions (cross-service). Owner noted per key; only the owner writes.
 * All tenant keys start with the organization id segment (MULTI-TENANCY P5).
 */
export const REDIS_KEYS = {
  /** owner core-api: current authz_version, SET post-commit on every bump. */
  authzVersion: (orgId: string) => `authz:ver:${orgId}`,
  /** owner core-api: compiled permission set. */
  authzSet: (orgId: string, membershipId: string, authzVersion: number) =>
    `authz:v1:${orgId}:${membershipId}:${authzVersion}`,
  /** owner core-api: permission keys valid in the org (core + permissions of ACTIVE modules). */
  authzCatalog: (orgId: string, authzVersion: number) => `authz:mods:v1:${orgId}:${authzVersion}`,
  /** owner core-api: per-user version (disable, revoke-all, platform role change). */
  userVersion: (userId: string) => `user:ver:${userId}`,
  /** owner core-api: revoked session marker (TTL 2 × billing principal cache TTL). */
  revokedSession: (sessionTokenHash: string) => `sess:revoked:${sessionTokenHash}`,
  /** owner billing-service: cached ResolvePrincipalResponse. */
  billingPrincipal: (sessionTokenHash: string, orgId: string, authzVersion: number, userVersion: number) =>
    `bctx:v1:${sessionTokenHash}:${orgId}:${authzVersion}:${userVersion}`,
  /** owner billing-service: user id of a session (known after the first resolve; selects `user:ver`). */
  billingPrincipalUser: (sessionTokenHash: string) => `bctx:uid:${sessionTokenHash}`,
  /** owner core-api: fixed-window rate-limit counter for a public endpoint + client address. */
  rateLimit: (bucket: string, client: string) => `rl:${bucket}:${client}`,
  /** owner billing-service: current entitlements_version, SET post-commit on every bump. */
  entitlementsVersion: (orgId: string) => `ent:ver:${orgId}`,
  /** owner core-api: cached snapshot from billing internal API. */
  entitlementsSnapshot: (orgId: string, version: number) => `ent:v1:${orgId}:${version}`,
  /** owner core-api: last-known-good snapshot (24 h) for degraded mode. */
  entitlementsLastKnownGood: (orgId: string) => `ent:lkg:${orgId}`,
  /** owner billing-service (written by any service via UsageMeter): hot meter counter. */
  usageCounter: (orgId: string, featureKey: string, periodStartIso: string) =>
    `usage:${orgId}:${featureKey}:${periodStartIso}`,
  /** owner core-api: Better Auth secondary storage (session lookup cache, rate limits, verification values). */
  betterAuth: (key: string) => `ba:${key}`,
  /** owner receiving service: service-token replay protection. */
  serviceTokenJti: (jti: string) => `svc:jti:${jti}`,
} as const;

export const CACHE_TTL_SECONDS = {
  authzSet: 600,
  authzCatalog: 600,
  billingPrincipal: 60,
  revokedSession: 120,
  entitlementsSnapshot: 600,
  entitlementsLastKnownGood: 86_400,
  serviceTokenJti: 90,
} as const;
