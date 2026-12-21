/**
 * P4-10 / AUTHORIZATION §10 — billing-service PrincipalGuard against Redis + the billing DB, with core-api's
 * `POST /internal/v1/authz/resolve` played by a stub HTTP server that VERIFIES billing's Ed25519 service token
 * (issuer, audience, scope `authz:resolve`, replay). The real core endpoint is covered by core-api
 * `internal-authz.int.test.ts` / `rbac-security.int.test.ts` (#5): core bumps/publishes `authz:ver` and
 * answers `membership: null` after removal — here we prove billing honours exactly those signals:
 *   no cookie 401 · cache miss → core, hit → no call · `authz:ver` bump → re-resolve (removed member 403)
 *   `user:ver` bump → re-resolve · `sess:revoked` → 401 without calling core · unknown org 404 ·
 *   not a member 403 · suspended org 403 unless @AllowSuspendedOrg · deny precedence · default deny ·
 *   billing.manage denial → audit.record_requested outbox row · core down + no cache → 503.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';

import { Controller, Get, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import {
  type CompiledPermissionSet,
  REDIS_KEYS,
  type ResolvePrincipalResponse,
  type ServiceTokenClaims,
} from '@nexuscore/contracts';
import { createLogger } from '@nexuscore/observability';
import {
  AllowSuspendedOrg,
  configureServiceApp,
  hashSessionToken,
  keyIdFor,
  type Listeners,
  MemberOnly,
  MemoryReplayStore,
  parseTrustedKeys,
  REDIS_CLIENT,
  type Redis,
  RequireAnyPermission,
  RequirePermissions,
  ServiceTokenVerifier,
  startServiceListeners,
} from '@nexuscore/service-kit';
import { generateKeyPairSync } from 'node:crypto';

import { AppModule } from '../app.module.js';
import { loadBillingServiceConfig } from '../config/billing-service.config.js';
import { PrismaService } from '../database/prisma.service.js';
import { BILLING_DB } from '../domain/tokens.js';

function makeKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    kid: keyIdFor(privateKey),
  };
}

@Controller('orgs/:orgId/billing/_probe')
class ProbeController {
  @Get('read')
  @RequirePermissions('billing.read')
  read() {
    return { ok: 'read' };
  }

  @Post('manage')
  @RequirePermissions('billing.manage')
  manage() {
    return { ok: 'manage' };
  }

  @Get('any')
  @RequireAnyPermission('billing.manage', 'billing.read')
  any() {
    return { ok: 'any' };
  }

  @Get('member')
  @MemberOnly()
  member() {
    return { ok: 'member' };
  }

  @Get('suspended-ok')
  @RequirePermissions('billing.read')
  @AllowSuspendedOrg()
  suspendedOk() {
    return { ok: 'suspended-ok' };
  }
}

const silent = createLogger({ service: 'billing-service', destination: new Writable({ write: (_c, _e, cb) => cb() }) });
const billingKey = makeKey();

type Principal = Extract<ResolvePrincipalResponse, { authenticated: true }>;
const set = (partial: Partial<CompiledPermissionSet> = {}): CompiledPermissionSet => ({
  orgGrants: [],
  orgDenies: [],
  scopedGrants: [],
  scopedDenies: [],
  nextExpiry: null,
  ...partial,
});

describe('billing-service PrincipalGuard (AUTHORIZATION §10)', () => {
  let listeners: Listeners;
  let base: string;
  let redis: Redis;
  let prisma: PrismaService;
  let stub: Server;
  let stubUrl: string;
  /** What the stub core answers, per raw session token. */
  const answers = new Map<string, (organizationId?: string) => ResolvePrincipalResponse>();
  const calls: { claims: ServiceTokenClaims; organizationId?: string; token: string | null }[] = [];

  const verifier = new ServiceTokenVerifier({
    audience: 'core-api',
    trustedKeys: parseTrustedKeys({ 'billing-service': { [billingKey.kid]: billingKey.publicPem } }),
    replayStore: new MemoryReplayStore(),
  });

  beforeAll(async () => {
    stub = createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        void (async () => {
          try {
            const [scheme, token] = (req.headers.authorization ?? '').split(' ');
            if (scheme !== 'Service' || !token) throw new Error('no service token');
            const { claims } = await verifier.verify(token);
            if (!claims.scope.includes('authz:resolve') || req.url !== '/internal/v1/authz/resolve')
              throw new Error('bad scope/path');
            const body = JSON.parse(raw) as { cookieHeader: string; organizationId?: string };
            const sessionToken = /session_token=([^.;]+)/.exec(body.cookieHeader)?.[1] ?? null;
            calls.push({ claims, organizationId: body.organizationId, token: sessionToken });
            const answer = (sessionToken && answers.get(sessionToken)?.(body.organizationId)) ?? {
              authenticated: false,
            };
            res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: answer }));
          } catch (error) {
            res
              .writeHead(401, { 'content-type': 'application/json' })
              .end(JSON.stringify({ error: { code: 'SERVICE_UNAUTHORIZED', message: String(error) } }));
          }
        })();
      });
    });
    await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
    stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

    const config = loadBillingServiceConfig({
      ...process.env,
      PORT: '0',
      INTERNAL_PORT: '0',
      HOST: '127.0.0.1',
      SERVICE_PRIVATE_KEY: billingKey.privatePem,
      SERVICE_TRUSTED_KEYS: '{}',
      CORE_INTERNAL_URL: stubUrl,
    });
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(config, silent)],
      controllers: [ProbeController],
    }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureServiceApp(app, {
      config: { NODE_ENV: 'test', SWAGGER_ENABLED: 'false' },
      logger: silent,
      swagger: { title: 'billing-service', description: 'test', version: '0' },
    });
    listeners = await startServiceListeners(app, { host: '127.0.0.1', port: 0, internalPort: 0 });
    base = `http://127.0.0.1:${listeners.publicPort}`;
    redis = app.get<Redis>(REDIS_CLIENT);
    prisma = app.get<PrismaService>(BILLING_DB);
  });

  afterAll(async () => {
    await listeners?.close();
    await new Promise((r) => stub?.close(r));
  });

  /** A fresh session + org scenario; returns helpers. */
  function scenario(perms: Partial<CompiledPermissionSet>, opts: { status?: 'active' | 'suspended' } = {}) {
    const token = randomBytes(16).toString('hex');
    const orgId = randomUUID();
    const userId = randomUUID();
    const state = { member: true, perms: set(perms), status: opts.status ?? 'active', authzVersion: 1 };
    answers.set(token, (organizationId): Principal => ({
      authenticated: true,
      user: { id: userId, email: 'u@example.test', name: 'U', emailVerified: true, platformRole: 'user' },
      sessionTokenHash: hashSessionToken(token),
      userVersion: 0,
      ...(organizationId === undefined
        ? {}
        : {
            organization:
              organizationId === orgId
                ? {
                    id: orgId,
                    status: state.status,
                    authzVersion: state.authzVersion,
                    membership: state.member
                      ? { id: randomUUID(), status: 'active', roleKeys: ['member'], isOwner: false }
                      : null,
                    permissions: state.member ? state.perms : null,
                  }
                : null,
          }),
    }));
    const cookie = `better-auth.session_token=${token}.c2lnbmF0dXJl`;
    const get = async (path: string, method = 'GET') => {
      const res = await fetch(`${base}/api/v1/orgs/${orgId}/billing/_probe/${path}`, {
        method,
        headers: { cookie },
      });
      return { status: res.status, body: (await res.json()) as { error?: { code: string; meta?: unknown } } };
    };
    const callsFor = () => calls.filter((c) => c.token === token).length;
    return { token, orgId, userId, state, get, callsFor };
  }

  it('no session cookie → 401; internal ping and health stay public for the guard', async () => {
    const res = await fetch(`${base}/api/v1/orgs/${randomUUID()}/billing/_probe/read`);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');
    expect((await fetch(`${base}/health/live`)).status).toBe(200);
  });

  it('resolves through core once (signed, scope authz:resolve), then serves from the version-keyed cache', async () => {
    const s = scenario({ orgGrants: ['billing.read'] });
    expect((await s.get('read')).status).toBe(200);
    expect(s.callsFor()).toBe(1);
    const call = calls.find((c) => c.token === s.token)!;
    expect(call.claims).toMatchObject({ iss: 'billing-service', aud: 'core-api', scope: ['authz:resolve'] });
    expect(call.organizationId).toBe(s.orgId);
    expect((await s.get('read')).status).toBe(200);
    expect((await s.get('member')).status).toBe(200);
    expect(s.callsFor()).toBe(1); // cache hits
    const ttl = await redis.ttl(REDIS_KEYS.billingPrincipal(hashSessionToken(s.token), s.orgId, 0, 0));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
  });

  it('#5 removed member: core bumps authz:ver → billing re-resolves on the next request → 403 NOT_A_MEMBER', async () => {
    const s = scenario({ orgGrants: ['billing.read'] });
    expect((await s.get('read')).status).toBe(200);
    s.state.member = false; // core removed the membership …
    expect((await s.get('read')).status).toBe(200); // … but has not published yet: cached (≤ 60 s)
    await redis.set(REDIS_KEYS.authzVersion(s.orgId), '2'); // … core's post-commit publish
    const res = await s.get('read');
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('NOT_A_MEMBER');
    expect(s.callsFor()).toBe(2);
  });

  it('#5 sign-out: sess:revoked marker → 401 without calling core; user:ver bump → re-resolve', async () => {
    const s = scenario({ orgGrants: ['billing.read'] });
    expect((await s.get('read')).status).toBe(200);
    await redis.incr(REDIS_KEYS.userVersion(s.userId));
    expect((await s.get('read')).status).toBe(200);
    expect(s.callsFor()).toBe(2);
    await redis.set(REDIS_KEYS.revokedSession(hashSessionToken(s.token)), '1', 'EX', 120);
    const res = await s.get('read');
    expect(res.status).toBe(401);
    expect(s.callsFor()).toBe(2);
  });

  it('core says unauthenticated → 401; unknown org → 404', async () => {
    const res = await fetch(`${base}/api/v1/orgs/${randomUUID()}/billing/_probe/read`, {
      headers: { cookie: 'better-auth.session_token=unknown.sig' },
    });
    expect(res.status).toBe(401);
    const s = scenario({ orgGrants: ['billing.read'] });
    const other = await fetch(`${base}/api/v1/orgs/${randomUUID()}/billing/_probe/read`, {
      headers: { cookie: `better-auth.session_token=${s.token}.sig` },
    });
    expect(other.status).toBe(404);
  });

  it('suspended org → 403 ORGANIZATION_SUSPENDED unless @AllowSuspendedOrg', async () => {
    const s = scenario({ orgGrants: ['billing.read'] }, { status: 'suspended' });
    expect((await s.get('read')).body.error?.code).toBe('ORGANIZATION_SUSPENDED');
    expect((await s.get('suspended-ok')).status).toBe(200);
  });

  it('explicit deny precedence, default deny, ANY semantics', async () => {
    const s = scenario({ orgGrants: ['billing.read', 'billing.manage'], orgDenies: ['billing.manage'] });
    expect((await s.get('read')).status).toBe(200);
    expect((await s.get('any')).status).toBe(200);
    const res = await s.get('manage', 'POST');
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: 'PERMISSION_DENIED', meta: { permission: 'billing.manage' } });
    const none = scenario({});
    expect((await none.get('read')).body.error?.code).toBe('PERMISSION_DENIED');
    expect((await none.get('any')).status).toBe(403);
    expect((await none.get('member')).status).toBe(200);
  });

  it('billing.manage denials are reported to core audit via an audit.record_requested outbox event', async () => {
    const s = scenario({ orgGrants: ['billing.read'] });
    expect((await s.get('manage', 'POST')).status).toBe(403);
    const row = await prisma.outboxEvent.findFirst({
      where: { type: 'audit.record_requested', organizationId: s.orgId },
    });
    expect(row?.payload).toMatchObject({
      actor: { type: 'user', userId: s.userId },
      payload: { action: 'authorization.denied', outcome: 'denied', resourceId: 'billing.manage' },
    });
    await prisma.outboxEvent.deleteMany({ where: { organizationId: s.orgId } });
  });

  it('core-api unreachable and no cached principal → 503 DEPENDENCY_UNAVAILABLE (fail closed)', async () => {
    const cached = scenario({ orgGrants: ['billing.read'] });
    expect((await cached.get('read')).status).toBe(200);
    await new Promise((r) => stub.close(r));
    stub.closeAllConnections();
    const fresh = scenario({ orgGrants: ['billing.read'] });
    const res = await fresh.get('read');
    expect(res.status).toBe(503);
    expect(res.body.error?.code).toBe('DEPENDENCY_UNAVAILABLE');
    // a principal cached for the current versions is still served (≤ 60 s, AUTHORIZATION §10.3)
    expect((await cached.get('read')).status).toBe(200);
  });
});
