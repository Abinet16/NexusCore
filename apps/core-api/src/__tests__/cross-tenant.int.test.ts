/**
 * P3-7 — cross-tenant matrix harness (MULTI-TENANCY §6 #1, #4; SECURITY §4 test 1).
 *
 * The route table is generated from the live Nest router (controller + method metadata, global prefix
 * applied), so every tenant route added later is covered automatically. For EVERY route under
 * `/api/v1/orgs/:orgId`:
 *   1. it declares `@RequirePermissions` or `@MemberOnly` (default-deny contract, AUTHORIZATION §8),
 *   2. no session → 401,
 *   3. user of org A with org B's id → 403 NOT_A_MEMBER (never 2xx, never B's data),
 *   4. unknown org id / malformed id → 404 ORGANIZATION_NOT_FOUND,
 *   5. org A's id but every other path parameter taken from org B (e.g. B's membership id) → 403/404,
 *   6. body smuggling: `organizationId` of B in the body of A's own write routes → 400 (strict DTOs).
 */
import { randomUUID } from 'node:crypto';

import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { API_BASE_PATH } from '@nexuscore/contracts';
import { IS_PUBLIC_KEY } from '@nexuscore/service-kit';

import { MEMBER_ONLY_KEY, REQUIRED_PERMISSIONS_KEY } from '../modules/authorization/decorators.js';
import { createVerifiedUser, HttpClient, startCoreApi, type TestCoreApi } from './support/test-app.js';

interface RouteInfo {
  method: string;
  path: string;
  permissions: string[] | undefined;
  memberOnly: boolean;
  isPublic: boolean;
}

const UNPREFIXED = [/^health(\/|$)/, /^internal(\/|$)/, /^api\/auth(\/|$)/];
const joinPath = (...parts: string[]) =>
  `/${parts
    .flatMap((p) => p.split('/'))
    .filter(Boolean)
    .join('/')}`;

/** Every HTTP route registered in the application, as served (global prefix applied). */
function discoverRoutes(api: TestCoreApi): RouteInfo[] {
  const routes: RouteInfo[] = [];
  for (const module of api.app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype as (new (...args: never[]) => unknown) | null;
      if (!controller) continue;
      const controllerPaths = ([] as string[]).concat(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
      const proto = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const methodPaths = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
        if (methodPaths === undefined) continue;
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
        const meta = <T>(key: string): T | undefined =>
          (Reflect.getMetadata(key, handler) as T | undefined) ??
          (Reflect.getMetadata(key, controller) as T | undefined);
        for (const cp of controllerPaths) {
          for (const mp of ([] as string[]).concat(methodPaths)) {
            const raw = joinPath(cp, mp).slice(1);
            const path = UNPREFIXED.some((re) => re.test(raw)) ? `/${raw}` : joinPath(API_BASE_PATH, raw);
            routes.push({
              method: method ?? 'ALL',
              path,
              permissions: meta<string[]>(REQUIRED_PERMISSIONS_KEY),
              memberOnly: meta<boolean>(MEMBER_ONLY_KEY) === true,
              isPublic: meta<boolean>(IS_PUBLIC_KEY) === true,
            });
          }
        }
      }
    }
  }
  return routes;
}

const fill = (path: string, params: Record<string, string>, fallback: string) =>
  path.replace(/:([A-Za-z0-9_]+)/g, (_m, name: string) => params[name] ?? fallback);

describe('cross-tenant matrix (generated from the router)', () => {
  let api: TestCoreApi;
  let tenantRoutes: RouteInfo[];
  let alice: HttpClient;
  let orgA: string;
  let orgB: string;
  let foreignMembershipId: string;

  beforeAll(async () => {
    api = await startCoreApi();
    const all = discoverRoutes(api);
    tenantRoutes = all.filter((r) => r.path.startsWith(`${API_BASE_PATH}/orgs/:orgId`));

    const a = await createVerifiedUser(api, 'tenant-a');
    const b = await createVerifiedUser(api, 'tenant-b');
    alice = a.client;
    orgA = (await a.client.post<{ data: { id: string } }>('/api/v1/orgs', { name: 'Tenant A' })).body.data.id;
    orgB = (await b.client.post<{ data: { id: string } }>('/api/v1/orgs', { name: 'Tenant B' })).body.data.id;
    foreignMembershipId = (
      await api.prisma.membership.findFirstOrThrow({ where: { organizationId: orgB }, select: { id: true } })
    ).id;
  });

  afterAll(async () => {
    if (!api) return;
    await api.prisma.outboxEvent.deleteMany({ where: { organizationId: { in: [orgA, orgB].filter(Boolean) } } });
    await api.close();
  });

  it('discovers the tenant routes of the application (harness is not vacuous)', () => {
    const signatures = tenantRoutes.map((r) => `${r.method} ${r.path}`);
    expect(signatures).toEqual(expect.arrayContaining(['GET /api/v1/orgs/:orgId', 'PATCH /api/v1/orgs/:orgId']));
  });

  it('every tenant route declares @RequirePermissions or @MemberOnly and none is public', () => {
    const undecorated = tenantRoutes.filter((r) => !(r.permissions?.length || r.memberOnly) || r.isPublic);
    expect(undecorated.map((r) => `${r.method} ${r.path}`)).toEqual([]);
  });

  it('every tenant route: no session → 401', async () => {
    const anon = new HttpClient(api.base, api.config.APP_URL);
    for (const route of tenantRoutes) {
      const res = await anon.request(route.method, fill(route.path, { orgId: orgA }, randomUUID()), {});
      expect({ route: `${route.method} ${route.path}`, status: res.status }).toEqual({
        route: `${route.method} ${route.path}`,
        status: 401,
      });
    }
  });

  it("every tenant route: member of org A using org B's id → 403 NOT_A_MEMBER", async () => {
    for (const route of tenantRoutes) {
      const res = await alice.request<{ error?: { code: string } }>(
        route.method,
        fill(route.path, { orgId: orgB }, randomUUID()),
        {},
      );
      expect({ route: `${route.method} ${route.path}`, status: res.status, code: res.body.error?.code }).toEqual({
        route: `${route.method} ${route.path}`,
        status: 403,
        code: 'NOT_A_MEMBER',
      });
    }
    // and B's data was not touched
    const orgBRow = await api.prisma.organization.findUniqueOrThrow({ where: { id: orgB } });
    expect(orgBRow.name).toBe('Tenant B');
  });

  it('every tenant route: unknown or malformed org id → 404 ORGANIZATION_NOT_FOUND', async () => {
    for (const route of tenantRoutes) {
      for (const orgId of [randomUUID(), 'not-a-uuid', `${orgA}x`]) {
        const res = await alice.request<{ error?: { code: string } }>(
          route.method,
          fill(route.path, { orgId }, randomUUID()),
          {},
        );
        expect({
          route: `${route.method} ${route.path}`,
          orgId,
          status: res.status,
          code: res.body.error?.code,
        }).toEqual({
          route: `${route.method} ${route.path}`,
          orgId,
          status: 404,
          code: 'ORGANIZATION_NOT_FOUND',
        });
      }
    }
  });

  it("every tenant route with resource ids: org A's id + org B's resource ids → 403/404", async () => {
    const withResources = tenantRoutes.filter((r) => /:(?!orgId\b)[A-Za-z]/.test(r.path));
    for (const route of withResources) {
      const res = await alice.request(route.method, fill(route.path, { orgId: orgA }, foreignMembershipId), {});
      expect([403, 404]).toContain(res.status);
    }
  });

  it("body smuggling: org B's organizationId in a write body on org A's routes → 400", async () => {
    const writes = tenantRoutes.filter((r) => ['POST', 'PUT', 'PATCH'].includes(r.method));
    expect(writes.length).toBeGreaterThan(0);
    for (const route of writes) {
      const res = await alice.request<{ error?: { code: string } }>(
        route.method,
        fill(route.path, { orgId: orgA }, randomUUID()),
        { organizationId: orgB },
      );
      expect({ route: `${route.method} ${route.path}`, status: res.status }).toEqual({
        route: `${route.method} ${route.path}`,
        status: 400,
      });
    }
  });
});
