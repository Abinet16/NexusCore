/**
 * Next.js 16 Proxy (formerly Middleware): redirects visitors without a session cookie away from protected
 * pages to `/login?next=…`. Optimistic UX check only (cookie presence, no DB/API call) — every API request
 * is authenticated and authorized by the backend. `/api/**` never reaches this matcher (rewrites).
 */
import { type NextRequest, NextResponse } from 'next/server';

import { loginPath } from './lib/safe-redirect';
import { hasSessionCookie, isProtectedPath } from './lib/session-cookie';

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (!isProtectedPath(pathname) || hasSessionCookie(request.cookies)) return NextResponse.next();
  return NextResponse.redirect(new URL(loginPath(`${pathname}${search}`), request.url));
}

export const config = {
  matcher: ['/o/:path*', '/select-organization/:path*', '/account/:path*', '/admin/:path*', '/settings/:path*'],
};
