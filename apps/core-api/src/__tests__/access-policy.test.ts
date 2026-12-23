import { AccessPolicy } from '../modules/authorization/application/access-policy.service.js';

const actor = { organizationId: 'o', membershipId: 'm', authzVersion: 1, userId: 'u' };
const orgScope = { scopeType: 'organization', scopeId: 'o' };

interface Opts {
  held?: string[];
  catalog?: string[];
  moduleKeys?: string[];
  rawGrants?: string[];
  owner?: boolean;
  deny?: string[];
}
const make = ({ held = [], catalog = [], moduleKeys = [], rawGrants = [], owner = false, deny = [] }: Opts) =>
  new AccessPolicy(
    { effectivePermissions: async () => held, catalog: async () => new Map(catalog.map((k) => [k, []])) } as never,
    {} as never,
    {
      moduleOwnedKeys: async (keys: string[]) => new Set(keys.filter((k) => moduleKeys.includes(k))),
      loadMembershipRows: async () => ({
        assignments: [
          {
            id: 'a',
            ...orgScope,
            role: { id: 'r', key: owner ? 'owner' : 'x', name: 'x', isSystem: owner, permissionKeys: rawGrants },
          },
        ],
        overrides: deny.map((permissionKey) => ({
          id: 'd',
          permissionKey,
          effect: 'DENY',
          ...orgScope,
          expiresAt: null,
        })),
      }),
    } as never,
  );

describe('AccessPolicy.assertCanGrant — module permissions of not-active modules', () => {
  const base = { held: ['roles.read'], catalog: ['roles.read'], moduleKeys: ['mod-x.items.read'] };
  it('allows an inert module permission the actor holds through raw role grants (regression: invite member)', async () => {
    await expect(
      make({ ...base, rawGrants: ['mod-x.items.read'] }).assertCanGrant(actor, ['roles.read', 'mod-x.items.read']),
    ).resolves.toBeUndefined();
  });
  it('allows it for an owner', async () => {
    await expect(make({ ...base, owner: true }).assertCanGrant(actor, ['mod-x.items.read'])).resolves.toBeUndefined();
  });
  it('rejects an inert module permission the actor would not hold (latent escalation)', async () => {
    await expect(make(base).assertCanGrant(actor, ['mod-x.items.read'])).rejects.toMatchObject({
      code: 'PRIVILEGE_ESCALATION',
    });
    await expect(
      make({ ...base, rawGrants: ['mod-x.items.read'], deny: ['mod-x.items.read'] }).assertCanGrant(actor, [
        'mod-x.items.read',
      ]),
    ).rejects.toMatchObject({ code: 'PRIVILEGE_ESCALATION' });
  });
  it('rejects non-module keys outside the catalog and valid permissions not held', async () => {
    await expect(make({ ...base, owner: true }).assertCanGrant(actor, ['bogus.perm'])).rejects.toMatchObject({
      code: 'PRIVILEGE_ESCALATION',
    });
    await expect(
      make({ ...base, catalog: ['roles.read', 'roles.manage'] }).assertCanGrant(actor, ['roles.manage']),
    ).rejects.toMatchObject({ code: 'PRIVILEGE_ESCALATION' });
  });
});
