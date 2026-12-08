/**
 * Remembers the last opened workspace per browser (UX only: the slug is re-validated against
 * `GET /me/organizations` before use). Storage can be unavailable (private mode) → silently ignored.
 */
const KEY = 'nexuscore.lastOrganizationSlug';

export function rememberLastOrganization(slug: string): void {
  try {
    window.localStorage.setItem(KEY, slug);
  } catch {
    /* storage unavailable */
  }
}

export function readLastOrganization(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function forgetLastOrganization(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
}
