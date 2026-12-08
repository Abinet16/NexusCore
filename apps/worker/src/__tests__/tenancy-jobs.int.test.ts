/**
 * P4-5 / P4-2 worker pieces against Compose Postgres + Redis, through the real WorkerModule:
 *   * `tenancy` queue scheduler runs `invitation.expire-scan`: a PENDING invitation past `expires_at`
 *     becomes EXPIRED (+ SYSTEM audit row) without any request;
 *   * `authorization.changed` (core outbox) → relay → `events.core` → `authorization.publish-version`
 *     re-publishes the org's current `authz_version` to Redis `authz:ver:{orgId}` (durable backup).
 */
import { randomUUID } from 'node:crypto';

import { type AuthorizationChangedEvent, REDIS_KEYS } from '@nexuscore/contracts';
import { CORE_DB, type CoreDbClient } from '@nexuscore/core-api/domain';
import { writeOutboxEvent } from '@nexuscore/service-kit';
import { Redis } from 'ioredis';

import { startWorker, type TestWorker, waitFor } from './support/harness.js';

describe('worker tenancy jobs & authz version backup (P4)', () => {
  let worker: TestWorker;
  let db: CoreDbClient;
  let redis: Redis;
  let orgId: string;

  beforeAll(async () => {
    process.env.INVITATION_EXPIRY_SCAN_INTERVAL_MS = '1000';
    worker = await startWorker();
    db = worker.app.get<CoreDbClient>(CORE_DB);
    redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');
    const suffix = randomUUID().slice(0, 8);
    orgId = (await db.organization.create({ data: { name: 'Worker P4', slug: `worker-p4-${suffix}` } })).id;
  });

  afterAll(async () => {
    delete process.env.INVITATION_EXPIRY_SCAN_INTERVAL_MS;
    await worker?.close();
    await db?.outboxEvent.deleteMany({ where: { organizationId: orgId } });
    redis?.disconnect();
  });

  it('invitation.expire-scan expires overdue PENDING invitations on its schedule', async () => {
    const invitation = await db.invitation.create({
      data: {
        organizationId: orgId,
        email: `expired-${randomUUID().slice(0, 8)}@example.test`,
        tokenHash: randomUUID().replace(/-/g, '').padEnd(64, '0'),
        expiresAt: new Date(Date.now() - 60_000),
        invitedById: randomUUID(),
      },
    });
    const status = await waitFor('invitation expired', async () => {
      const row = await db.invitation.findUniqueOrThrow({ where: { id: invitation.id } });
      return row.status === 'EXPIRED' ? row.status : undefined;
    });
    expect(status).toBe('EXPIRED');
    expect(
      await db.auditLog.count({
        where: { resourceId: invitation.id, action: 'invitation.expired', actorType: 'SYSTEM' },
      }),
    ).toBe(1);
  });

  it('authorization.changed re-publishes authz:ver from the database', async () => {
    const { authzVersion } = await db.organization.update({
      where: { id: orgId },
      data: { authzVersion: { increment: 3 } },
      select: { authzVersion: true },
    });
    await redis.del(REDIS_KEYS.authzVersion(orgId)); // simulate a lost post-commit write
    await db.$transaction((tx) =>
      writeOutboxEvent<AuthorizationChangedEvent['type'], AuthorizationChangedEvent['payload']>(tx, {
        source: 'core-api',
        type: 'authorization.changed',
        aggregateType: 'organization',
        aggregateId: orgId,
        organizationId: orgId,
        payload: { organizationId: orgId, authzVersion },
      }),
    );
    const value = await waitFor(
      'authz:ver republished',
      async () => (await redis.get(REDIS_KEYS.authzVersion(orgId))) ?? undefined,
    );
    expect(value).toBe(String(authzVersion));
  });
});
