import { CORE_PERMISSION_DEFINITIONS, SYSTEM_ROLE_GRANTS } from '@nexuscore/contracts';
import { evaluatePermission } from '@nexuscore/service-kit';

import {
  type AssignmentRow,
  compilePermissionSet,
  explainPermissions,
  type OverrideRow,
  type PermissionCatalog,
} from '../modules/authorization/domain/permission-set.js';

const ORG = '0193a8a4-0000-7000-8000-00000000000a';
const NOW = new Date('2026-06-01T12:00:00Z');
const PM = 'pm.projects.update';

const catalog: PermissionCatalog = new Map<string, string[]>([
  ...CORE_PERMISSION_DEFINITIONS.map((d) => [d.key, []] as [string, string[]]),
  [PM, ['pm.project']],
]);

const role = (key: string, permissionKeys: readonly string[], isSystem = true) => ({
  id: `role-${key}`,
  key,
  name: key,
  isSystem,
  permissionKeys,
});
const assign = (r: AssignmentRow['role'], scope: [string, string] = ['organization', ORG]): AssignmentRow => ({
  id: `a-${r.key}-${scope[1]}`,
  scopeType: scope[0],
  scopeId: scope[1],
  role: r,
});
const override = (permissionKey: string, effect: 'ALLOW' | 'DENY', extra: Partial<OverrideRow> = {}): OverrideRow => ({
  id: `o-${permissionKey}-${effect}`,
  permissionKey,
  effect,
  scopeType: 'organization',
  scopeId: ORG,
  expiresAt: null,
  ...extra,
});
const member = role('member', SYSTEM_ROLE_GRANTS.member);

describe('compilePermissionSet (AUTHORIZATION §5 step 5)', () => {
  it('owner (system role, org scope) gets every permission valid in the org and ignores overrides', () => {
    const set = compilePermissionSet(
      ORG,
      { assignments: [assign(role('owner', []))], overrides: [override('billing.manage', 'DENY')] },
      catalog,
      NOW,
    );
    expect(set.orgGrants).toEqual([...catalog.keys()].sort());
    expect(set.orgDenies).toEqual([]);
    expect(evaluatePermission(set, ORG, 'billing.manage').allowed).toBe(true);
  });

  it('a custom role named "owner" is not the owner', () => {
    const set = compilePermissionSet(ORG, { assignments: [assign(role('owner', [], false))], overrides: [] }, catalog);
    expect(set.orgGrants).toEqual([]);
  });

  it('role grants + overrides with deny precedence; unknown permissions dropped', () => {
    const set = compilePermissionSet(
      ORG,
      {
        assignments: [assign(role('custom', ['members.read', 'nope.unknown'], false)), assign(member)],
        overrides: [override('audit.read', 'ALLOW'), override('members.read', 'DENY'), override('x.y.z', 'ALLOW')],
      },
      catalog,
      NOW,
    );
    expect(set.orgGrants).toEqual(['audit.read', 'members.read', 'modules.read', 'organization.read']);
    expect(set.orgDenies).toEqual(['members.read']);
    expect(evaluatePermission(set, ORG, 'members.read').reason).toBe('EXPLICIT_DENY');
    expect(evaluatePermission(set, ORG, 'audit.read').allowed).toBe(true);
    expect(evaluatePermission(set, ORG, 'roles.manage').reason).toBe('NO_GRANT');
  });

  it('expired overrides are ignored; nextExpiry is the earliest live expiry', () => {
    const set = compilePermissionSet(
      ORG,
      {
        assignments: [],
        overrides: [
          override('audit.read', 'ALLOW', { expiresAt: new Date('2026-06-01T11:00:00Z') }),
          override('roles.read', 'ALLOW', { expiresAt: new Date('2026-06-02T00:00:00Z') }),
          override('settings.read', 'ALLOW', { expiresAt: new Date('2026-06-01T13:00:00Z') }),
        ],
      },
      catalog,
      NOW,
    );
    expect(set.orgGrants).toEqual(['roles.read', 'settings.read']);
    expect(set.nextExpiry).toBe('2026-06-01T13:00:00.000Z');
  });

  it('resource scopes only for permissions scopable to that type', () => {
    const scoped = role('pm-editor', [PM, 'members.read'], false);
    const set = compilePermissionSet(
      ORG,
      {
        assignments: [assign(scoped, ['pm.project', 'p1']), assign(scoped, ['other.thing', 'x'])],
        overrides: [
          override(PM, 'DENY', { scopeType: 'pm.project', scopeId: 'p2' }),
          override('members.read', 'ALLOW', { scopeType: 'pm.project', scopeId: 'p1' }),
        ],
      },
      catalog,
      NOW,
    );
    expect(set.orgGrants).toEqual([]);
    expect(set.scopedGrants).toEqual([[PM, 'pm.project', 'p1']]);
    expect(set.scopedDenies).toEqual([[PM, 'pm.project', 'p2']]);
  });

  it('module permissions vanish when the module is not active (not in the catalog)', () => {
    const withoutModule: PermissionCatalog = new Map([...catalog].filter(([k]) => k !== PM));
    const set = compilePermissionSet(
      ORG,
      { assignments: [assign(role('pm', [PM], false))], overrides: [] },
      withoutModule,
    );
    expect(set.orgGrants).toEqual([]);
  });

  it('an org-scope row pointing at another organization is ignored', () => {
    const set = compilePermissionSet(
      ORG,
      { assignments: [assign(member, ['organization', 'another-org'])], overrides: [] },
      catalog,
    );
    expect(set.orgGrants).toEqual([]);
  });
});

describe('explainPermissions', () => {
  it('lists the effective permissions and every source', () => {
    const view = explainPermissions(
      ORG,
      'm1',
      { assignments: [assign(member)], overrides: [override('members.read', 'DENY'), override('audit.read', 'ALLOW')] },
      catalog,
      NOW,
    );
    expect(view.permissions).toEqual(['audit.read', 'modules.read', 'organization.read']);
    expect(view.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ permission: 'members.read', effect: 'deny', kind: 'override' }),
        expect.objectContaining({ permission: 'members.read', effect: 'allow', kind: 'role', sourceName: 'member' }),
        expect.objectContaining({ permission: 'audit.read', effect: 'allow', kind: 'override' }),
      ]),
    );
  });
});
