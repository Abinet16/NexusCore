import type { MyOrganization } from '@nexuscore/contracts';

import { safeNextPath } from '@/lib/safe-redirect';

export const ORGANIZATION_PICKER_PATH = '/select-organization';

export const workspacePath = (slug: string) => `/o/${encodeURIComponent(slug)}`;

/**
 * Where to go after signing in: a safe `?next=` target, else the last workspace if the user is still a
 * member, else the organization picker (which also offers "create organization").
 */
export function resolvePostLoginPath(input: {
  next?: string | null;
  organizations?: readonly MyOrganization[] | null;
  lastOrganizationSlug?: string | null;
}): string {
  const next = safeNextPath(input.next);
  if (next) return next;
  const last = input.lastOrganizationSlug;
  if (last && input.organizations?.some((org) => org.slug === last)) return workspacePath(last);
  return ORGANIZATION_PICKER_PATH;
}
