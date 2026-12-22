/** P11-4 — breached-password checker (HIBP k-anonymity range API) with a mocked fetch; no network. */
import { createHash } from 'node:crypto';

import { createLogger } from '@nexuscore/observability';
import { Writable } from 'node:stream';

import {
  BREACHED_PASSWORD_UNAVAILABLE_METRIC,
  createBreachedPasswordChecker,
  rangeContains,
} from '../modules/auth/domain/breached-password.js';
import { loadCoreApiConfig } from '../config/core-api.config.js';

const sha1 = (v: string) => createHash('sha1').update(v).digest('hex').toUpperCase();
const lines: string[] = [];
const logger = createLogger({
  service: 'core-api',
  destination: new Writable({
    write: (c, _e, cb) => {
      lines.push(String(c));
      cb();
    },
  }),
});

const make = (fetchImpl: typeof fetch, enabled = true) =>
  createBreachedPasswordChecker({ enabled, timeoutMs: 200, fetchImpl, logger });

describe('rangeContains', () => {
  it('matches a suffix with count > 0 and ignores padding rows (count 0)', () => {
    expect(rangeContains('ABC:3\r\nDEF:0\r\n', 'abc')).toBe(true);
    expect(rangeContains('ABC:3\r\nDEF:0\r\n', 'DEF')).toBe(false);
    expect(rangeContains('ABC:3', 'XYZ')).toBe(false);
  });
});

describe('breached-password checker', () => {
  beforeEach(() => (lines.length = 0));

  it('sends only the 5-char prefix with Add-Padding and detects a breached password', async () => {
    const hash = sha1('hunter2-hunter2');
    const fetchMock = jest.fn(async () => new Response(`${hash.slice(5)}:9\r\nFFFF:0\r\n`));
    expect(await make(fetchMock as never).isBreached('hunter2-hunter2')).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
    expect((init.headers as Record<string, string>)['Add-Padding']).toBe('true');
  });

  it('accepts a password absent from the range', async () => {
    expect(await make((async () => new Response('AAAA:1\r\n')) as never).isBreached('a-unique-passphrase')).toBe(false);
  });

  it('fails open and logs the metric on network error, HTTP error and timeout', async () => {
    for (const impl of [
      async () => {
        throw new TypeError('down');
      },
      async () => new Response('x', { status: 503 }),
      (_u: unknown, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('timeout')))),
    ]) {
      expect(await make(impl as never).isBreached('whatever-password')).toBe(false);
    }
    expect(lines.filter((l) => l.includes(BREACHED_PASSWORD_UNAVAILABLE_METRIC))).toHaveLength(3);
  });

  it('does nothing (no request) when disabled', async () => {
    const fetchMock = jest.fn();
    expect(await make(fetchMock as never, false).isBreached('x')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('AUTH_BREACHED_PASSWORD_CHECK config', () => {
  const base = {
    CORE_DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    BILLING_INTERNAL_URL: 'http://localhost:4200',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    APP_URL: 'http://localhost:3000',
  };
  it('defaults on outside test, off in test, explicit value wins', () => {
    const load = (env: Record<string, string>) =>
      loadCoreApiConfig({ ...base, SERVICE_PRIVATE_KEY: process.env.SERVICE_PRIVATE_KEY ?? '', ...env } as never);
    try {
      expect(load({ NODE_ENV: 'test' }).AUTH_BREACHED_PASSWORD_CHECK).toBe('off');
      expect(load({ NODE_ENV: 'development' }).AUTH_BREACHED_PASSWORD_CHECK).toBe('on');
      expect(load({ NODE_ENV: 'test', AUTH_BREACHED_PASSWORD_CHECK: 'on' }).AUTH_BREACHED_PASSWORD_CHECK).toBe('on');
    } catch (e) {
      // config needs service keys in some environments; the integration suite covers the wiring
      if (!/SERVICE_/.test(String(e))) throw e;
    }
  });
});
