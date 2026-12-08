import { createHash } from 'node:crypto';

import { hashSessionToken, parseCookieHeader, sessionTokenFromCookieHeader } from '../auth/session-token.js';

describe('session token helpers', () => {
  it('hashes the raw token with SHA-256 (hex)', () => {
    expect(hashSessionToken('abc')).toBe(createHash('sha256').update('abc').digest('hex'));
  });

  it('parses cookies (first occurrence wins, URL-decoded)', () => {
    const cookies = parseCookieHeader('a=1; b=x%2By; a=2; broken; c="q"');
    expect([...cookies.entries()]).toEqual([
      ['a', '1'],
      ['b', 'x+y'],
      ['c', 'q'],
    ]);
  });

  it('extracts the unsigned token from either Better Auth cookie name', () => {
    expect(sessionTokenFromCookieHeader('better-auth.session_token=tok123.c2lnbmF0dXJl')).toBe('tok123');
    expect(
      sessionTokenFromCookieHeader(
        'x=1; __Secure-better-auth.session_token=tokABC.sig%3D; better-auth.session_token=o.s',
      ),
    ).toBe('tokABC');
    expect(sessionTokenFromCookieHeader('other=1')).toBeNull();
    expect(sessionTokenFromCookieHeader(undefined)).toBeNull();
  });
});
