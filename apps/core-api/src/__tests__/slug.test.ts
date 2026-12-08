import { candidateSlug, isValidSlug, slugify } from '../modules/organizations/domain/slug.js';

describe('organization slugs (SECURITY §3.4)', () => {
  it('derives a lower-case hyphenated slug from a name', () => {
    expect(slugify('Acme, Inc.')).toBe('acme-inc');
    expect(slugify('  Café  Société ')).toBe('cafe-societe');
    expect(slugify('***')).toBe('');
  });

  it('validates the slug rule, length and reserved words', () => {
    expect(isValidSlug('acme-inc')).toBe(true);
    for (const bad of ['ab', 'Acme', 'a--b', '-ab', 'ab-', 'admin', 'x'.repeat(49)])
      expect(isValidSlug(bad)).toBe(false);
  });

  it('first candidate is the base; later candidates (and unusable bases) get a random suffix', () => {
    expect(candidateSlug('Acme Inc', 0)).toBe('acme-inc');
    expect(candidateSlug('Acme Inc', 1)).toMatch(/^acme-inc-[a-z0-9]{6}$/);
    expect(candidateSlug('Admin', 0)).toMatch(/^admin-[a-z0-9]{6}$/);
    expect(candidateSlug('!!', 0)).toMatch(/^org-[a-z0-9]{6}$/);
    expect(isValidSlug(candidateSlug('x'.repeat(200), 3))).toBe(true);
  });
});
