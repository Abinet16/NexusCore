/**
 * P7-1 — audit query API, export (entitlement-gated), billing-event consumers and retention, against real
 * Postgres/Redis through the real AppModule. The worker's export job and consumers are exercised by calling
 * the same domain-library functions the worker runs (the BullMQ hop is covered by worker tests).
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { EVENT_TYPES, type IntegrationEvent, REDIS_KEYS } from '@nexuscore/contracts';
import type { PrismaClient } from '@nexuscore/db-core';
import { consumeOnce } from '@nexuscore/service-kit';

import { auditIngestHandler, notificationIngestHandler } from '../domain/billing-events.handlers.js';
import { processPendingAuditExports } from '../domain/jobs/audit-export.js';
import { purgeExpiredAuditLogs } from '../domain/jobs/audit-retention.js';
import { unlimitedSnapshot } from './support/billing-stub.js';
import { addMember, cleanupOrgs, createOrg, type TestOrg } from './support/rbac.js';
import { createVerifiedUser, startCoreApi, type TestCoreApi } from './support/test-app.js';

type Page = {
  data: { id: string; action: string; outcome: string; organizationId: string | null }[];
  meta: { pagination: { type: string; limit: number; nextCursor: string | null } };
};
type Err = { error: { code: string } };

describe('audit logs (P7-1)', () => {
  let api: TestCoreApi;
  let exportDir: string;
  const orgIds: string[] = [];

  beforeAll(async () => {
    exportDir = await mkdtemp(path.join(tmpdir(), 'audit-export-'));
    api = await startCoreApi({ AUDIT_EXPORT_DIR: exportDir });
  });
  afterAll(async () => {
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  async function newOrg(label: string, auditExport = true): Promise<TestOrg> {
    const org = await createOrg(api, label);
    orgIds.push(org.orgId);
    const snapshot = unlimitedSnapshot(org.orgId, 1);
    snapshot.features['flag.audit_export'] = { type: 'boolean', enabled: auditExport, limit: null };
    api.billing.set(snapshot);
    await api.redis.set(REDIS_KEYS.entitlementsVersion(org.orgId), '1');
    return org;
  }

  async function seed(
    orgId: string,
    rows: { action: string; at: string; outcome?: 'SUCCESS' | 'DENIED'; resourceId?: string; actorUserId?: string }[],
  ) {
    await api.prisma.auditLog.createMany({
      data: rows.map((r) => ({
        organizationId: orgId,
        actorType: 'USER' as const,
        actorUserId: r.actorUserId ?? null,
        action: r.action,
        outcome: r.outcome ?? 'SUCCESS',
        resourceType: 'widget',
        resourceId: r.resourceId ?? null,
        metadata: { note: 'n', apiKey: 'sk_live_secret' },
        createdAt: new Date(r.at),
      })),
    });
  }

  describe('query API', () => {
    let org: TestOrg;
    let other: TestOrg;
    const actor = randomUUID();

    beforeAll(async () => {
      org = await newOrg('aud-a');
      other = await newOrg('aud-b');
      await seed(org.orgId, [
        { action: 'widget.created', at: '2020-01-01T00:00:01Z', resourceId: 'w1', actorUserId: actor },
        { action: 'widget.updated', at: '2020-01-01T00:00:02Z', resourceId: 'w1' },
        { action: 'widget.deleted', at: '2020-01-01T00:00:03Z', resourceId: 'w2', outcome: 'DENIED' },
        { action: 'billing.plan_changed', at: '2020-01-02T00:00:00Z' },
        { action: 'billing.paid', at: '2020-01-03T00:00:00Z' },
      ]);
      await seed(other.orgId, [{ action: 'widget.secret_of_b', at: '2020-01-01T00:00:00Z' }]);
    });

    it('lists newest first and filters by prefix, exact action, actor, resource, outcome and dates', async () => {
      const get = async (qs: string) => (await org.owner.client.get<Page>(`${org.base}/audit-logs?${qs}`)).body.data;
      expect((await get('action=widget.*&limit=100')).map((r) => r.action)).toEqual([
        'widget.deleted',
        'widget.updated',
        'widget.created',
      ]);
      expect((await get('action=billing.paid')).map((r) => r.action)).toEqual(['billing.paid']);
      expect((await get(`actorUserId=${actor}`)).map((r) => r.action)).toEqual(['widget.created']);
      expect((await get('resourceType=widget&resourceId=w1')).map((r) => r.action)).toEqual([
        'widget.updated',
        'widget.created',
      ]);
      expect((await get('outcome=denied')).map((r) => r.action)).toEqual(['widget.deleted']);
      expect((await get('from=2020-01-02T00:00:00Z&to=2020-01-02T23:59:59Z')).map((r) => r.action)).toEqual([
        'billing.plan_changed',
      ]);
      const all = await get('limit=100');
      expect(all.every((r) => r.organizationId === org.orgId)).toBe(true);
      expect(all.map((r) => r.action)).not.toContain('widget.secret_of_b');
    });

    it('cursor pagination walks every row exactly once', async () => {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res: { body: Page } = await org.owner.client.get<Page>(
          `${org.base}/audit-logs?limit=2${cursor ? `&cursor=${cursor}` : ''}`,
        );
        expect(res.body.meta.pagination.type).toBe('cursor');
        seen.push(...res.body.data.map((r) => r.id));
        cursor = res.body.meta.pagination.nextCursor;
        pages++;
      } while (cursor && pages < 50);
      const total = await api.prisma.auditLog.count({ where: { organizationId: org.orgId } });
      expect(seen).toHaveLength(total);
      expect(new Set(seen).size).toBe(total);
    });

    it('rejects malformed filters and cursors with 400', async () => {
      expect((await org.owner.client.get<Err>(`${org.base}/audit-logs?cursor=garbage`)).status).toBe(400);
      expect((await org.owner.client.get<Err>(`${org.base}/audit-logs?outcome=nope`)).status).toBe(400);
      expect((await org.owner.client.get<Err>(`${org.base}/audit-logs?organizationId=${other.orgId}`)).status).toBe(
        400,
      );
    });

    it('detail returns the entry with redacted metadata; other-org ids are 404', async () => {
      const row = await api.prisma.auditLog.findFirstOrThrow({
        where: { organizationId: org.orgId, action: 'billing.paid' },
      });
      const ok = await org.owner.client.get<{ data: { id: string; metadata: Record<string, string> } }>(
        `${org.base}/audit-logs/${row.id}`,
      );
      expect(ok.status).toBe(200);
      expect(ok.body.data.metadata).toEqual({ note: 'n', apiKey: '[redacted]' });
      const foreign = await api.prisma.auditLog.findFirstOrThrow({
        where: { organizationId: other.orgId, action: 'widget.secret_of_b' },
      });
      expect((await org.owner.client.get(`${org.base}/audit-logs/${foreign.id}`)).status).toBe(404);
      expect((await org.owner.client.get(`${org.base}/audit-logs/not-a-uuid`)).status).toBe(404);
    });

    it("tenant isolation: another org's owner cannot read this org; members without audit.read get 403", async () => {
      const cross = await other.owner.client.get<Err>(`${org.base}/audit-logs`);
      expect([403, 404]).toContain(cross.status);
      expect((await other.owner.client.get(`${org.base}/audit-logs/${randomUUID()}`)).status).toBeGreaterThanOrEqual(
        403,
      );
      const member = await addMember(api, org, 'aud-member', ['member']);
      const denied = await member.client.get<Err>(`${org.base}/audit-logs`);
      expect(denied.status).toBe(403);
      expect(denied.body.error.code).toBe('PERMISSION_DENIED');
      expect((await member.client.get(`${org.base}/audit-logs/${randomUUID()}`)).status).toBe(403);
    });

    it('platform admin API: support/admin read cross-org (audited), tenants cannot', async () => {
      const support = await createVerifiedUser(api, 'aud-support', { platformRole: 'PLATFORM_SUPPORT' });
      const res = await support.client.get<Page>(
        `/api/v1/admin/audit-logs?organizationId=${org.orgId}&action=widget.*&limit=100`,
      );
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(3);
      expect(res.body.data.every((r) => r.organizationId === org.orgId)).toBe(true);
      expect(
        await api.prisma.auditLog.count({
          where: { organizationId: org.orgId, action: 'admin.audit_logs_viewed', actorUserId: support.userId },
        }),
      ).toBe(1);
      expect((await org.owner.client.get(`/api/v1/admin/audit-logs`)).status).toBe(403);
    });
  });

  describe('export', () => {
    it('is gated by flag.audit_export (403 ENTITLEMENT_REQUIRED) and needs audit.read', async () => {
      const org = await newOrg('exp-off', false);
      const res = await org.owner.client.post<Err>(`${org.base}/audit-logs/exports`, {});
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ENTITLEMENT_REQUIRED');
      expect(await api.prisma.auditExport.count({ where: { organizationId: org.orgId } })).toBe(0);

      const on = await newOrg('exp-perm');
      const member = await addMember(api, on, 'exp-member', ['member']);
      expect((await member.client.post<Err>(`${on.base}/audit-logs/exports`, {})).status).toBe(403);
    });

    it('happy path: request → worker job writes CSV → status → download; other orgs get 404', async () => {
      const org = await newOrg('exp-ok');
      const other = await newOrg('exp-other');
      await seed(org.orgId, [
        { action: 'widget.created', at: '2020-02-01T00:00:00Z', resourceId: 'a,"b"' },
        { action: 'widget.updated', at: '2020-02-02T00:00:00Z' },
        { action: 'other.thing', at: '2020-02-03T00:00:00Z' },
      ]);
      const created = await org.owner.client.post<{
        data: { id: string; status: string; downloadPath: string | null };
      }>(`${org.base}/audit-logs/exports`, { action: 'widget.*' });
      expect(created.status).toBe(202);
      expect(created.body.data.status).toBe('pending');
      const id = created.body.data.id;
      const dl0 = await org.owner.client.get<Err>(`${org.base}/audit-logs/exports/${id}/download`);
      expect(dl0.status).toBe(409);

      expect(await processPendingAuditExports(api.prisma as PrismaClient, { dir: exportDir })).toMatchObject({
        failed: 0,
      });
      const status = await org.owner.client.get<{ data: { status: string; rowCount: number; downloadPath: string } }>(
        `${org.base}/audit-logs/exports/${id}`,
      );
      expect(status.body.data).toMatchObject({ status: 'completed', rowCount: 2 });
      expect(status.body.data.downloadPath).toContain(`/audit-logs/exports/${id}/download`);

      const download = await fetch(`${api.base}${status.body.data.downloadPath}`, {
        headers: { cookie: org.owner.client.cookieHeader, origin: api.config.APP_URL },
      });
      expect(download.status).toBe(200);
      expect(download.headers.get('content-type')).toContain('text/csv');
      const csv = await download.text();
      const lines = csv.trim().split('\r\n');
      expect(lines).toHaveLength(3);
      expect(lines[0]).toMatch(/^id,createdAt,organizationId,/);
      expect(csv).toContain('widget.updated');
      expect(csv).not.toContain('other.thing');
      expect(csv).not.toContain('sk_live_secret');
      expect(csv).toContain('"a,""b"""');
      expect(await readFile(path.join(exportDir, org.orgId, `${id}.csv`), 'utf8')).toBe(csv);

      expect((await other.owner.client.get(`${other.base}/audit-logs/exports/${id}`)).status).toBe(404);
      expect((await other.owner.client.get(`${other.base}/audit-logs/exports/${id}/download`)).status).toBe(404);
      expect([403, 404]).toContain((await other.owner.client.get(`${org.base}/audit-logs/exports/${id}`)).status);
    });
  });

  describe('billing event consumers (inbox-idempotent)', () => {
    const event = (orgId: string, type: string, payload: Record<string, unknown>): IntegrationEvent => ({
      id: randomUUID(),
      type,
      version: 1,
      source: 'billing-service',
      organizationId: orgId,
      occurredAt: new Date().toISOString(),
      traceparent: null,
      actor: { type: 'system' },
      payload,
    });
    const run = (e: IntegrationEvent, handler: typeof auditIngestHandler) =>
      consumeOnce(api.prisma, e, handler.consumer, (tx) => handler.handle(e, tx));

    it('audit.record_requested stores one row, replay is a duplicate', async () => {
      const org = await newOrg('cons-audit');
      const e = event(org.orgId, EVENT_TYPES.AUDIT_RECORD_REQUESTED, {
        action: 'billing.plan_changed',
        outcome: 'success',
        resourceType: 'subscription',
        resourceId: randomUUID(),
        metadata: { to: 'pro', secretToken: 'x' },
      });
      expect((await run(e, auditIngestHandler)).status).toBe('processed');
      expect((await run(e, auditIngestHandler)).status).toBe('duplicate');
      const rows = await api.prisma.auditLog.findMany({
        where: { organizationId: org.orgId, action: 'billing.plan_changed' },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.metadata).toMatchObject({ source: 'billing-service', eventId: e.id });
    });

    it('notification.requested stores in-app rows for billing contacts only; replay adds nothing', async () => {
      const org = await newOrg('cons-notif');
      const billing = await addMember(api, org, 'cons-billing', ['billing_manager']);
      const plain = await addMember(api, org, 'cons-plain', ['member']);
      const e = event(org.orgId, EVENT_TYPES.NOTIFICATION_REQUESTED, {
        recipients: { kind: 'billing_contacts' },
        type: 'billing.payment_failed',
        title: 'Payment failed',
        body: 'Please update your card.',
        actionUrl: '/orgs/x/billing',
        channels: ['in_app', 'email'],
      });
      expect((await run(e, notificationIngestHandler)).status).toBe('processed');
      expect((await run(e, notificationIngestHandler)).status).toBe('duplicate');
      const rows = await api.prisma.notification.findMany({ where: { organizationId: org.orgId } });
      const recipients = rows.map((r) => r.userId).sort();
      expect(recipients).toEqual([org.owner.userId, billing.userId].sort());
      expect(recipients).not.toContain(plain.userId);
      expect(rows[0]).toMatchObject({
        type: 'billing.payment_failed',
        title: 'Payment failed',
        actionUrl: '/orgs/x/billing',
      });

      // explicit users: non-members are ignored; absolute (external) action urls are dropped
      const stranger = await createVerifiedUser(api, 'cons-stranger');
      const e2 = event(org.orgId, EVENT_TYPES.NOTIFICATION_REQUESTED, {
        recipients: { kind: 'users', userIds: [plain.userId, stranger.userId] },
        type: 't',
        title: 'T',
        body: 'B',
        actionUrl: 'https://evil.test/x',
        channels: ['in_app'],
      });
      await run(e2, notificationIngestHandler);
      const rows2 = await api.prisma.notification.findMany({ where: { organizationId: org.orgId, type: 't' } });
      expect(rows2.map((r) => r.userId)).toEqual([plain.userId]);
      expect(rows2[0]!.actionUrl).toBeNull();
    });
  });

  describe('retention', () => {
    it('purges only rows older than the window, in batches; the trigger still blocks normal deletes', async () => {
      const org = await newOrg('retention');
      const old = new Date(Date.now() - 500 * 86_400_000);
      await api.prisma.auditLog.createMany({
        data: Array.from({ length: 3 }, () => ({
          organizationId: org.orgId,
          actorType: 'SYSTEM' as const,
          action: 'old.event',
          createdAt: old,
        })),
      });
      await api.prisma.auditLog.create({
        data: {
          organizationId: org.orgId,
          actorType: 'SYSTEM',
          action: 'recent.event',
          createdAt: new Date(Date.now() - 100 * 86_400_000),
        },
      });
      await expect(
        api.prisma.auditLog.deleteMany({ where: { action: 'old.event', organizationId: org.orgId } }),
      ).rejects.toThrow();
      const first = await purgeExpiredAuditLogs(api.prisma as PrismaClient, {
        retentionDays: 400,
        batchSize: 2,
        maxBatches: 1,
      });
      expect(first.deleted).toBeGreaterThanOrEqual(2);
      await purgeExpiredAuditLogs(api.prisma as PrismaClient, { retentionDays: 400, batchSize: 100 });
      expect(await api.prisma.auditLog.count({ where: { organizationId: org.orgId, action: 'old.event' } })).toBe(0);
      expect(await api.prisma.auditLog.count({ where: { organizationId: org.orgId, action: 'recent.event' } })).toBe(1);
      await expect(
        purgeExpiredAuditLogs(api.prisma as PrismaClient, { retentionDays: 30, batchSize: 1 }),
      ).rejects.toThrow();
    });
  });
});
