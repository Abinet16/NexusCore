/**
 * Optimistic session check for the proxy (UX only — the API authenticates every request, SECURITY §3.1):
 * presence of a Better Auth session cookie, never its validity.
 */
import { SESSION_COOKIE_NAMES } from '@nexuscore/contracts';

/** Path prefixes that need a session (workspace, picker, account, platform admin). */
export const PROTECTED_PATH_PREFIXES = ['/o', '/select-organization', '/account', '/admin', '/settings'] as const;

export const isProtectedPath = (pathname: string) =>
  PROTECTED_PATH_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

export const hasSessionCookie = (cookies: { has(name: string): boolean }) =>
  SESSION_COOKIE_NAMES.some((name) => cookies.has(name));
