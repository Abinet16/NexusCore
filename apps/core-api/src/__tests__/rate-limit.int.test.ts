/**
 * SECURITY §3.1: Better Auth rate limiting is on by default and stored in Redis (secondary storage,
 * `ba:*` keys): the 4th sign-in attempt from one client within 10 s is rejected with 429, other clients
 * are unaffected. R-4: attempts against one e-mail address are also limited across client addresses.
 */
import { REDIS_KEYS } from '@nexuscore/contracts';

import { startCoreApi, type TestCoreApi, uniqueEmail } from './support/test-app.js';

describe('auth rate limiting (integration)', () => {
  let api: TestCoreApi;

  beforeAll(async () => {
    api = await startCoreApi({ AUTH_RATE_LIMIT_ENABLED: 'true', AUTH_SIGNIN_EMAIL_RATE_LIMIT: '3' });
  });

  afterAll(async () => {
    await api?.close();
  });

  const signIn = (ip: string, email = uniqueEmail('ratelimit')) =>
    fetch(`${api.base}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: api.config.APP_URL, 'x-forwarded-for': ip },
      body: JSON.stringify({ email, password: 'wrong-password-123' }),
    });
  const randomIp = () => `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

  it('limits sign-in attempts per client IP using Redis', async () => {
    const ip = `198.51.100.${Math.floor(Math.random() * 250) + 1}`;
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await signIn(ip)).status);
    expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
    expect(statuses[3]).toBe(429);
    expect((await signIn('203.0.113.7')).status).toBe(401);
    const keys = await api.redis.keys(REDIS_KEYS.betterAuth('*'));
    expect(keys.some((k) => k.includes(ip))).toBe(true);
  });

  it('limits sign-in attempts per e-mail address across client addresses (hashed key, no address in Redis)', async () => {
    const email = uniqueEmail('ratelimit-email');
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await signIn(randomIp(), email)).status);
    expect(statuses).toEqual([401, 401, 401, 429]);
    const body = (await (await signIn(randomIp(), email.toUpperCase())).json()) as { code?: string };
    expect(body.code).toBe('RATE_LIMITED');
    expect((await signIn(randomIp())).status).toBe(401);
    const keys = await api.redis.keys(REDIS_KEYS.rateLimit('signin-email', '*'));
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.some((k) => k.includes(email))).toBe(false);
  });
});
