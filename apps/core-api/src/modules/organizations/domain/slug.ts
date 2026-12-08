/**
 * Organization slug rules (SECURITY §3.4): `^[a-z0-9](-?[a-z0-9])*$`, 3–48 chars, not reserved, unique
 * case-insensitively (DB index `organizations_slug_lower_uq`). When the client sends no slug it is
 * derived from the name; collisions get a random suffix.
 */
import { randomBytes } from 'node:crypto';

import {
  ORGANIZATION_SLUG_MAX_LENGTH,
  ORGANIZATION_SLUG_MIN_LENGTH,
  ORGANIZATION_SLUG_PATTERN,
  RESERVED_ORGANIZATION_SLUGS,
} from '@nexuscore/contracts';

const SUFFIX_LENGTH = 6;

export function isValidSlug(slug: string): boolean {
  return (
    slug.length >= ORGANIZATION_SLUG_MIN_LENGTH &&
    slug.length <= ORGANIZATION_SLUG_MAX_LENGTH &&
    ORGANIZATION_SLUG_PATTERN.test(slug) &&
    !RESERVED_ORGANIZATION_SLUGS.includes(slug)
  );
}

/** Lower-case ASCII slug from a display name ("Acme, Inc." → "acme-inc"); may be too short/reserved. */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, ORGANIZATION_SLUG_MAX_LENGTH - SUFFIX_LENGTH - 1)
    .replace(/-+$/g, '');
}

export function randomSlugSuffix(): string {
  return randomBytes(8)
    .toString('base64url')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .padEnd(SUFFIX_LENGTH, '0')
    .slice(0, SUFFIX_LENGTH);
}

/**
 * Candidate slug for attempt `n` (0-based): the derived base first (when valid), then base + suffix.
 * Always returns a valid slug.
 */
export function candidateSlug(name: string, attempt: number): string {
  const base = slugify(name);
  if (attempt === 0 && isValidSlug(base)) return base;
  const prefix = base.length > 0 ? base : 'org';
  const slug = `${prefix}-${randomSlugSuffix()}`;
  return isValidSlug(slug) ? slug : `org-${randomSlugSuffix()}`;
}
