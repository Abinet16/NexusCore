import { effectiveOrgWidePermissions, evaluateOrgWide } from '../modules/authorization/domain/permission-resolver.js';

const set = (overrides: Partial<Parameters<typeof evaluateOrgWide>[0]> = {}) => ({
  roleKeys: ['member'],
  roleGrants: ['organization.read', 'members.read', 'modules.read'],
  allowOverrides: [] as string[],
  denyOverrides: [] as string[],
  ...overrides,
});

describe('org-wide permission evaluation (AUTHORIZATION §5)', () => {
  it('grants role permissions and denies everything else by default', () => {
    expect(evaluateOrgWide(set(), 'organization.read')).toEqual({ allowed: true, reason: 'GRANTED' });
    expect(evaluateOrgWide(set(), 'organization.update')).toEqual({ allowed: false, reason: 'NO_GRANT' });
  });

  it('explicit DENY beats a role grant and an ALLOW override', () => {
    const s = set({ denyOverrides: ['organization.read'], allowOverrides: ['organization.read'] });
    expect(evaluateOrgWide(s, 'organization.read')).toEqual({ allowed: false, reason: 'EXPLICIT_DENY' });
  });

  it('ALLOW overrides grant beyond roles', () => {
    expect(evaluateOrgWide(set({ allowOverrides: ['audit.read'] }), 'audit.read').allowed).toBe(true);
  });

  it('owner has every core permission and ignores overrides', () => {
    const owner = set({ roleKeys: ['owner'], roleGrants: [], denyOverrides: ['organization.delete'] });
    expect(evaluateOrgWide(owner, 'organization.delete')).toEqual({ allowed: true, reason: 'GRANTED' });
    expect(effectiveOrgWidePermissions(owner)).toContain('billing.manage');
  });

  it('unknown permissions are denied, even for owners', () => {
    expect(evaluateOrgWide(set({ roleKeys: ['owner'] }), 'nope.nothing')).toEqual({
      allowed: false,
      reason: 'UNKNOWN_PERMISSION',
    });
  });

  it('effective permissions apply deny precedence', () => {
    expect(
      effectiveOrgWidePermissions(set({ allowOverrides: ['audit.read'], denyOverrides: ['members.read'] })),
    ).toEqual(['audit.read', 'modules.read', 'organization.read']);
  });
});
