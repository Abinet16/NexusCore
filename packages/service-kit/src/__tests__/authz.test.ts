import 'reflect-metadata';

import { Controller, Delete, Get, Module, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { CompiledPermissionSet } from '@nexuscore/contracts';

import {
  assertTenantRoutesDeclarePermissions,
  declaredRoutes,
  findUndecoratedTenantRoutes,
  MemberOnly,
  RequireAnyPermission,
  RequirePermissions,
} from '../authz/authz-decorators.js';
import {
  applicableScopes,
  effectiveOrgPermissions,
  evaluatePermission,
  permissionSetTtlSeconds,
  resolveAccessibleScopes,
} from '../authz/authz-evaluator.js';
import { TenantRouteCheckModule } from '../authz/tenant-route-check.module.js';

const ORG = '0193a8a4-0000-7000-8000-000000000001';
const P = 'pm.projects.update';
const PROJECT = { type: 'pm.project', id: 'p1' };
const TASK = { type: 'pm.task', id: 't1', ancestors: [{ type: 'pm.project', id: 'p1' }] };

const set = (partial: Partial<CompiledPermissionSet> = {}): CompiledPermissionSet => ({
  orgGrants: [],
  orgDenies: [],
  scopedGrants: [],
  scopedDenies: [],
  nextExpiry: null,
  ...partial,
});

describe('authz evaluator (AUTHORIZATION §5)', () => {
  it('default deny', () => {
    expect(evaluatePermission(set(), ORG, P)).toEqual({ allowed: false, reason: 'NO_GRANT' });
    expect(evaluatePermission(set(), ORG, P, PROJECT)).toEqual({ allowed: false, reason: 'NO_GRANT' });
  });

  it('org-wide grant applies to every resource; resource grant only to that resource and its descendants', () => {
    expect(evaluatePermission(set({ orgGrants: [P] }), ORG, P, PROJECT).allowed).toBe(true);
    const scoped = set({ scopedGrants: [[P, 'pm.project', 'p1']] });
    expect(evaluatePermission(scoped, ORG, P).allowed).toBe(false); // org-level check
    expect(evaluatePermission(scoped, ORG, P, PROJECT).allowed).toBe(true);
    expect(evaluatePermission(scoped, ORG, P, { type: 'pm.project', id: 'p2' }).allowed).toBe(false);
    expect(evaluatePermission(scoped, ORG, P, TASK).allowed).toBe(true); // via ancestor
  });

  describe('explicit deny wins across all scope combinations', () => {
    const grants = [
      ['org grant', { orgGrants: [P] }],
      ['resource grant', { scopedGrants: [[P, 'pm.project', 'p1']] }],
      ['ancestor grant', { scopedGrants: [[P, 'pm.project', 'p1']] }],
    ] as const;
    const denies = [
      ['org deny', { orgDenies: [P] }],
      ['resource deny', { scopedDenies: [[P, 'pm.task', 't1']] }],
      ['ancestor deny', { scopedDenies: [[P, 'pm.project', 'p1']] }],
    ] as const;
    for (const [gName, g] of grants)
      for (const [dName, d] of denies)
        it(`${dName} beats ${gName}`, () => {
          const s = set({
            ...(g as unknown as Partial<CompiledPermissionSet>),
            ...(d as unknown as Partial<CompiledPermissionSet>),
          });
          expect(evaluatePermission(s, ORG, P, TASK)).toEqual({ allowed: false, reason: 'EXPLICIT_DENY' });
        });

    it('a deny on another resource does not affect this one', () => {
      const s = set({ orgGrants: [P], scopedDenies: [[P, 'pm.project', 'p2']] });
      expect(evaluatePermission(s, ORG, P, PROJECT).allowed).toBe(true);
      expect(evaluatePermission(s, ORG, P, { type: 'pm.project', id: 'p2' }).reason).toBe('EXPLICIT_DENY');
    });

    it('a deny of another permission does not affect this one', () => {
      const s = set({ orgGrants: [P, 'members.read'], orgDenies: ['members.read'] });
      expect(evaluatePermission(s, ORG, P).allowed).toBe(true);
    });
  });

  it('a scope tuple of another organization never matches the org scope', () => {
    const s = set({ scopedGrants: [[P, 'organization', 'other-org']] });
    expect(evaluatePermission(s, ORG, P).allowed).toBe(false);
  });

  it('unknown permissions are denied when the catalog is given', () => {
    const s = set({ orgGrants: [P] });
    expect(evaluatePermission(s, ORG, P, undefined, { knownPermissions: new Set(['members.read']) })).toEqual({
      allowed: false,
      reason: 'UNKNOWN_PERMISSION',
    });
  });

  it('applicable scopes = org ∪ resource ∪ ancestors', () => {
    expect(applicableScopes(ORG, TASK).size).toBe(3);
    expect(applicableScopes(ORG).size).toBe(1);
  });

  it('effective org permissions apply deny precedence and dedupe', () => {
    expect(
      effectiveOrgPermissions(
        set({ orgGrants: ['billing.read', 'audit.read', 'billing.read', 'roles.read'], orgDenies: ['roles.read'] }),
      ),
    ).toEqual(['audit.read', 'billing.read']);
  });

  it('resolveAccessibleScopes', () => {
    expect(resolveAccessibleScopes(set({ orgGrants: [P] }), P, 'pm.project')).toEqual({ all: true, deniedIds: [] });
    expect(
      resolveAccessibleScopes(
        set({
          scopedGrants: [
            [P, 'pm.project', 'p1'],
            [P, 'pm.project', 'p2'],
            [P, 'pm.task', 't9'],
          ],
          scopedDenies: [[P, 'pm.project', 'p2']],
        }),
        P,
        'pm.project',
      ),
    ).toEqual({ all: false, ids: ['p1'], deniedIds: ['p2'] });
    expect(resolveAccessibleScopes(set({ orgGrants: [P], orgDenies: [P] }), P, 'pm.project')).toEqual({
      all: false,
      ids: [],
      deniedIds: [],
    });
  });

  it('cache TTL never outlives the next override expiry', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(permissionSetTtlSeconds(set(), 600, now)).toBe(600);
    expect(permissionSetTtlSeconds(set({ nextExpiry: '2026-01-01T00:01:00Z' }), 600, now)).toBe(60);
    expect(permissionSetTtlSeconds(set({ nextExpiry: '2025-12-31T00:00:00Z' }), 600, now)).toBe(1);
  });
});

describe('tenant route declarations (AUTHORIZATION §8 boot check)', () => {
  @Controller('orgs/:orgId/things')
  class GoodController {
    @Get()
    @RequirePermissions('things.read')
    list() {}

    @Post(':thingId')
    @RequireAnyPermission('things.update', 'things.manage')
    update() {}

    @Get('mine')
    @MemberOnly()
    mine() {}
  }

  @Controller('orgs/:orgId/leaky')
  class BadController {
    @Get()
    @RequirePermissions('leaky.read')
    ok() {}

    @Delete(':id')
    forgot() {}
  }

  @Controller('me')
  class UserController {
    @Get()
    me() {}
  }

  it('declaredRoutes reads paths, methods and requirements', () => {
    const routes = declaredRoutes(GoodController);
    expect(routes.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /orgs/:orgId/things',
      'POST /orgs/:orgId/things/:thingId',
      'GET /orgs/:orgId/things/mine',
    ]);
    expect(routes[1]!.requirement).toEqual({ mode: 'any', permissions: ['things.update', 'things.manage'] });
  });

  it('finds undecorated tenant routes only', () => {
    expect(
      findUndecoratedTenantRoutes([GoodController, BadController, UserController]).map((r) => `${r.method} ${r.path}`),
    ).toEqual(['DELETE /orgs/:orgId/leaky/:id']);
    expect(() => assertTenantRoutesDeclarePermissions([GoodController, UserController])).not.toThrow();
  });

  it('a Nest application with an undecorated tenant route fails to start', async () => {
    @Module({ imports: [TenantRouteCheckModule], controllers: [GoodController, BadController] })
    class BadApp {}
    const moduleRef = await Test.createTestingModule({ imports: [BadApp] }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    await expect(app.init()).rejects.toThrow(/DELETE \/orgs\/:orgId\/leaky\/:id \(BadController\.forgot\)/);
  });

  it('a Nest application whose tenant routes are all declared starts', async () => {
    @Module({ imports: [TenantRouteCheckModule], controllers: [GoodController, UserController] })
    class GoodApp {}
    const moduleRef = await Test.createTestingModule({ imports: [GoodApp] }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    await expect(app.init()).resolves.toBeDefined();
    await app.close();
  });

  it('decorators reject an empty permission list', () => {
    expect(() => RequirePermissions(...([] as unknown as [string]))).toThrow();
  });
});
