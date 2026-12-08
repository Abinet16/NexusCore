import { checkPermission } from '../permissions';

const source = {
  permissions: ['members.read', 'roles.read'] as never[],
  scopedPermissions: [{ permission: 'crm.deal.update' as never, scope: { type: 'crm.pipeline', id: 'p1' } }],
};

describe('checkPermission (UI gating over the /context permission set)', () => {
  it('requires every key by default and one key in "any" mode', () => {
    expect(checkPermission(source, { permission: 'members.read' })).toBe(true);
    expect(checkPermission(source, { permission: ['members.read', 'roles.read'] })).toBe(true);
    expect(checkPermission(source, { permission: ['members.read', 'members.delete'] })).toBe(false);
    expect(checkPermission(source, { permission: ['members.delete', 'roles.read'], mode: 'any' })).toBe(true);
    expect(checkPermission(source, { permission: ['members.delete', 'roles.manage'], mode: 'any' })).toBe(false);
  });

  it('honours resource-scoped grants only for that resource', () => {
    expect(checkPermission(source, { permission: 'crm.deal.update' })).toBe(false);
    expect(
      checkPermission(source, { permission: 'crm.deal.update', resource: { type: 'crm.pipeline', id: 'p1' } }),
    ).toBe(true);
    expect(
      checkPermission(source, { permission: 'crm.deal.update', resource: { type: 'crm.pipeline', id: 'p2' } }),
    ).toBe(false);
  });

  it('denies without a permission set and allows an empty requirement', () => {
    expect(checkPermission(null, { permission: 'members.read' })).toBe(false);
    expect(checkPermission(undefined, { permission: [] })).toBe(false);
    expect(checkPermission(source, { permission: [] })).toBe(true);
  });
});
