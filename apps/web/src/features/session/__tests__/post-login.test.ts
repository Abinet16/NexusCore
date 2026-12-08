import type { MyOrganization } from '@nexuscore/contracts';

import { resolvePostLoginPath, workspacePath } from '../post-login';

const org = (slug: string): MyOrganization => ({
  id: `id-${slug}`,
  name: slug,
  slug,
  logoUrl: null,
  status: 'active',
  membershipId: `m-${slug}`,
  roles: [],
});

describe('resolvePostLoginPath', () => {
  it('prefers a safe next target', () => {
    expect(resolvePostLoginPath({ next: '/o/acme/members', organizations: [org('beta')] })).toBe('/o/acme/members');
  });

  it('ignores unsafe next targets', () => {
    expect(resolvePostLoginPath({ next: '//evil.example', organizations: [] })).toBe('/select-organization');
  });

  it('returns to the last workspace only while still a member', () => {
    expect(resolvePostLoginPath({ organizations: [org('acme')], lastOrganizationSlug: 'acme' })).toBe('/o/acme');
    expect(resolvePostLoginPath({ organizations: [org('beta')], lastOrganizationSlug: 'acme' })).toBe(
      '/select-organization',
    );
    expect(resolvePostLoginPath({ organizations: null, lastOrganizationSlug: 'acme' })).toBe('/select-organization');
  });

  it('builds workspace paths', () => {
    expect(workspacePath('acme')).toBe('/o/acme');
  });
});
