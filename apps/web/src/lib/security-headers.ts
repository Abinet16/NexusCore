/**
 * Browser security headers of the web app (SECURITY §3.2), applied to every response by `next.config.ts`.
 *
 * CSP notes: Next.js App Router hydrates with inline bootstrap scripts and Ant Design injects its CSS-in-JS at
 * runtime, so `script-src`/`style-src` need `'unsafe-inline'` until the proxy issues per-request nonces
 * (tracked in docs/SECURITY-REVIEW-P11.md). Everything that gives CSP its value stays strict: same-origin only
 * for connect/img/font/frame, no plugins, no framing (`frame-ancestors 'none'`), fixed `base-uri` / `form-action`.
 * Development additionally needs `'unsafe-eval'` (React refresh) and websockets (HMR).
 */

export interface SecurityHeader {
  key: string;
  value: string;
}

export function contentSecurityPolicy(production: boolean): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", "'unsafe-inline'", ...(production ? [] : ["'unsafe-eval'"])],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:'],
    'font-src': ["'self'", 'data:'],
    'connect-src': ["'self'", ...(production ? [] : ['ws:', 'wss:'])],
    'frame-src': ["'none'"],
    'frame-ancestors': ["'none'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'manifest-src': ["'self'"],
    'worker-src': ["'self'", 'blob:'],
  };
  const policy = Object.entries(directives).map(([name, values]) => `${name} ${values.join(' ')}`);
  if (production) policy.push('upgrade-insecure-requests');
  return policy.join('; ');
}

export function securityHeaders(production: boolean): SecurityHeader[] {
  return [
    { key: 'Content-Security-Policy', value: contentSecurityPolicy(production) },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    },
    { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
    ...(production
      ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' }]
      : []),
  ];
}
