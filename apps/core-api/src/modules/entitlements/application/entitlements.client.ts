/**
 * EntitlementsClient — core-api's EntitlementsPort over billing-service snapshots (ARCHITECTURE §6.4,
 * BILLING §6.2–§6.3):
 *
 *   current version = max(Redis ent:ver:{org} (billing, post-commit), organizations.entitlements_version mirror)
 *   ent:v1:{org}:{ver} (10 min) → miss → GET billing /internal/v1/entitlements/:orgId → cache + ent:lkg:{org} (24 h)
 *
 * Reads (`/context`) are never blocked: billing down → last-known-good snapshot (`degraded`), else null.
 * Mutations gated by features / limits FAIL CLOSED: they need a snapshot at the current version (cached or
 * fetched); billing unreachable without one → 503 DEPENDENCY_UNAVAILABLE.
 * The browser never supplies plan or entitlement data — everything comes from billing's database.
 */
import { Inject, Injectable } from '@nestjs/common';
import {
  CACHE_TTL_SECONDS,
  type EntitlementSnapshot,
  type EntitlementSnapshotResponse,
  INTERNAL_SCOPES,
  REDIS_KEYS,
} from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import { AppException, type InternalHttpClient, LOGGER, REDIS_CLIENT, type Redis } from '@nexuscore/service-kit';

import type { CoreTx } from '../../../database/transaction-host.js';
import { EntitlementsRepository } from '../infrastructure/entitlements.repository.js';

export const ENTITLEMENTS_BILLING_CLIENT = Symbol.for('core-api.entitlements.billing-client');

export interface ResolvedEntitlements {
  response: EntitlementSnapshotResponse;
  /** Served from the last-known-good cache because billing-service was unreachable. */
  degraded: boolean;
}

interface LastKnownGood {
  response: EntitlementSnapshotResponse;
  fetchedAt: string;
}

const unavailable = (cause?: unknown) =>
  new AppException('DEPENDENCY_UNAVAILABLE', 'Billing is temporarily unavailable. Try again shortly.', {
    meta: { dependency: 'billing-service' },
    ...(cause ? { cause } : {}),
  });

@Injectable()
export class EntitlementsClient {
  constructor(
    @Inject(ENTITLEMENTS_BILLING_CLIENT) private readonly billing: InternalHttpClient,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly repo: EntitlementsRepository,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  private async currentVersion(organizationId: string, mirror?: number): Promise<number> {
    const mirrorVersion = mirror ?? (await this.repo.mirrorVersion(organizationId));
    try {
      const published = await this.redis.get(REDIS_KEYS.entitlementsVersion(organizationId));
      return Math.max(published === null ? 0 : Number(published) || 0, mirrorVersion);
    } catch {
      return mirrorVersion;
    }
  }

  private async cached<T>(key: string): Promise<T | null> {
    try {
      const raw = await this.redis.get(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }

  /**
   * Snapshot for a MUTATION (current version required, fail closed) or a READ (`mode: 'read'`: last-known-good
   * when billing is down, null when nothing is known).
   */
  async resolve(organizationId: string, opts: { mode: 'write'; mirrorVersion?: number }): Promise<ResolvedEntitlements>;
  async resolve(
    organizationId: string,
    opts: { mode: 'read'; mirrorVersion?: number },
  ): Promise<ResolvedEntitlements | null>;
  async resolve(
    organizationId: string,
    opts: { mode: 'read' | 'write'; mirrorVersion?: number },
  ): Promise<ResolvedEntitlements | null> {
    const version = await this.currentVersion(organizationId, opts.mirrorVersion);
    const hit = await this.cached<EntitlementSnapshotResponse>(
      REDIS_KEYS.entitlementsSnapshot(organizationId, version),
    );
    if (hit) return { response: hit, degraded: false };
    try {
      const response = await this.billing.get<EntitlementSnapshotResponse>(`/entitlements/${organizationId}`, [
        INTERNAL_SCOPES.ENTITLEMENTS_READ,
      ]);
      await this.store(organizationId, version, response);
      return { response, degraded: false };
    } catch (error) {
      this.logger.warn({ err: error, organizationId }, 'billing entitlements unavailable');
      const lkg = await this.cached<LastKnownGood>(REDIS_KEYS.entitlementsLastKnownGood(organizationId));
      // a last-known-good snapshot AT the current version is a current snapshot → writes may proceed
      if (lkg && lkg.response.snapshot.version >= version) return { response: lkg.response, degraded: true };
      if (opts.mode === 'read') return lkg ? { response: lkg.response, degraded: true } : null;
      throw unavailable(error);
    }
  }

  private async store(organizationId: string, version: number, response: EntitlementSnapshotResponse) {
    const json = JSON.stringify(response);
    const lkg: LastKnownGood = { response, fetchedAt: new Date().toISOString() };
    try {
      const multi = this.redis
        .multi()
        .set(
          REDIS_KEYS.entitlementsSnapshot(organizationId, version),
          json,
          'EX',
          CACHE_TTL_SECONDS.entitlementsSnapshot,
        )
        .set(
          REDIS_KEYS.entitlementsLastKnownGood(organizationId),
          JSON.stringify(lkg),
          'EX',
          CACHE_TTL_SECONDS.entitlementsLastKnownGood,
        );
      if (response.snapshot.version > version)
        multi.set(
          REDIS_KEYS.entitlementsSnapshot(organizationId, response.snapshot.version),
          json,
          'EX',
          CACHE_TTL_SECONDS.entitlementsSnapshot,
        );
      await multi.exec();
    } catch (error) {
      this.logger.warn({ err: error, organizationId }, 'entitlement snapshot cache write failed');
    }
  }

  /** 403 ENTITLEMENT_REQUIRED / SUBSCRIPTION_INACTIVE unless the feature is enabled (mutations). */
  assertFeature(snapshot: EntitlementSnapshot, featureKey: string): void {
    if (snapshot.readOnly)
      throw new AppException('SUBSCRIPTION_INACTIVE', 'The subscription is suspended: this action is unavailable.', {
        meta: { feature: featureKey },
      });
    if (!snapshot.features[featureKey]?.enabled)
      throw new AppException('ENTITLEMENT_REQUIRED', 'Your plan does not include this feature.', {
        meta: { feature: featureKey },
      });
  }

  /** Feature check for a mutation (fetches a current snapshot first; fail closed). */
  async requireFeature(organizationId: string, featureKey: string, mirrorVersion?: number): Promise<void> {
    const { response } = await this.resolve(organizationId, {
      mode: 'write',
      ...(mirrorVersion !== undefined ? { mirrorVersion } : {}),
    });
    this.assertFeature(response.snapshot, featureKey);
  }

  /**
   * Limit check inside the creating transaction (BILLING §6.3): takes the advisory lock, counts the gauge and
   * compares `current + adding` with the snapshot limit → 403 LIMIT_EXCEEDED (`meta.feature/limit/current`).
   * `snapshot` must be resolved (mode write) BEFORE the transaction — no network call while holding the lock.
   */
  async assertWithinLimit(
    tx: CoreTx,
    snapshot: EntitlementSnapshot,
    featureKey: string,
    measure: (tx: CoreTx) => Promise<number>,
    adding = 1,
  ): Promise<void> {
    if (snapshot.readOnly)
      throw new AppException('SUBSCRIPTION_INACTIVE', 'The subscription is suspended: this action is unavailable.', {
        meta: { feature: featureKey },
      });
    await this.repo.lockLimit(tx, snapshot.organizationId, featureKey);
    const feature = snapshot.features[featureKey];
    const limit = feature?.enabled ? feature.limit : 0;
    if (limit === null || limit === undefined) return; // unlimited
    const current = await measure(tx);
    if (current + adding > limit)
      throw new AppException('LIMIT_EXCEEDED', 'Your plan limit has been reached.', {
        meta: { feature: featureKey, limit, current },
      });
  }

  /** Member-seat check (`limit.members`) inside the caller's transaction. */
  assertMemberSeat(tx: CoreTx, snapshot: EntitlementSnapshot): Promise<void> {
    return this.assertWithinLimit(tx, snapshot, 'limit.members', (inner) =>
      this.repo.memberSeats(inner, snapshot.organizationId),
    );
  }
}
