/**
 * Open-redirect protection (SECURITY §3.4) for `?next=` targets: only same-origin, absolute paths
 * (`/x`, not `//host`, `/\host` or `scheme:`) and never back to an auth page.
 */
const AUTH_PATHS = ['/login', '/register', '/forgot-password', '/reset-password', '/verify-email'];

export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string' || raw.length > 2048) return null;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return null;
  // reject control characters (browsers strip tab/newline → `/\n/evil.com` becomes `//evil.com`)
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  let url: URL;
  try {
    url = new URL(raw, 'http://nexuscore.invalid');
  } catch {
    return null;
  }
  if (url.origin !== 'http://nexuscore.invalid') return null;
  if (AUTH_PATHS.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`))) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** `/login?next=<current path>` for a protected location. */
export function loginPath(next?: string | null): string {
  const safe = safeNextPath(next);
  return safe ? `/login?next=${encodeURIComponent(safe)}` : '/login';
}

/**
 * `next` worth carrying from sign-in into sign-up: only an invitation page (a brand-new account has no
 * workspace yet, so any other target would just end on the organization picker anyway).
 */
export function registrationNextPath(raw: string | null | undefined): string | null {
  const safe = safeNextPath(raw);
  return safe?.startsWith('/invitations/') ? safe : null;
}
