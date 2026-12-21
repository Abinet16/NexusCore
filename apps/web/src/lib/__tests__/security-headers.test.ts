import { contentSecurityPolicy, securityHeaders } from '../security-headers';

const headerMap = (production: boolean) => new Map(securityHeaders(production).map((h) => [h.key, h.value]));

describe('security headers (SECURITY §3.2)', () => {
  it('production: strict CSP, HSTS with preload, no framing, nosniff, referrer and permissions policy', () => {
    const h = headerMap(true);
    const csp = h.get('Content-Security-Policy')!;
    for (const directive of [
      "default-src 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "connect-src 'self'",
      'upgrade-insecure-requests',
    ])
      expect(csp).toContain(directive);
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toMatch(/\*|https?:/);
    expect(h.get('Strict-Transport-Security')).toBe('max-age=63072000; includeSubDomains; preload');
    expect(h.get('X-Frame-Options')).toBe('DENY');
    expect(h.get('X-Content-Type-Options')).toBe('nosniff');
    expect(h.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(h.get('Permissions-Policy')).toContain('camera=()');
  });

  it('development: allows React refresh / HMR only there and never sets HSTS', () => {
    const csp = contentSecurityPolicy(false);
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toContain('ws:');
    expect(csp).not.toContain('upgrade-insecure-requests');
    expect(headerMap(false).has('Strict-Transport-Security')).toBe(false);
  });
});
