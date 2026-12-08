import { NextRequest } from 'next/server';

import { config, proxy } from '../../proxy';
import { hasSessionCookie, isProtectedPath } from '../session-cookie';

const request = (path: string, cookie?: string) =>
  new NextRequest(new URL(path, 'http://localhost:3100'), cookie ? { headers: { cookie } } : {});

describe('proxy (optimistic session redirect)', () => {
  it('classifies protected paths', () => {
    expect(isProtectedPath('/o/acme')).toBe(true);
    expect(isProtectedPath('/o')).toBe(true);
    expect(isProtectedPath('/select-organization')).toBe(true);
    expect(isProtectedPath('/admin/users')).toBe(true);
    expect(isProtectedPath('/organization')).toBe(false);
    expect(isProtectedPath('/login')).toBe(false);
    expect(isProtectedPath('/')).toBe(false);
  });

  it('detects both Better Auth cookie names', () => {
    expect(hasSessionCookie(new Map([['better-auth.session_token', 'x']]))).toBe(true);
    expect(hasSessionCookie(new Map([['__Secure-better-auth.session_token', 'x']]))).toBe(true);
    expect(hasSessionCookie(new Map([['other', 'x']]))).toBe(false);
  });

  it('redirects to /login?next=… without a session cookie', () => {
    const res = proxy(request('/o/acme?tab=1'));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('http://localhost:3100/login?next=%2Fo%2Facme%3Ftab%3D1');
  });

  it('lets requests with a session cookie through (validity is checked by the API)', () => {
    const res = proxy(request('/o/acme', 'better-auth.session_token=abc.def'));
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });

  it('never matches API or static paths', () => {
    expect(config.matcher.every((m) => !m.startsWith('/api') && !m.startsWith('/_next'))).toBe(true);
  });
});
