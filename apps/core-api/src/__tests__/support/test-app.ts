/**
 * Integration-test harness: the real core-api AppModule (Better Auth, guards, modules) against Compose
 * Postgres (schema core), Redis and Mailpit, on ephemeral ports with ephemeral Ed25519 keys and an
 * ephemeral BETTER_AUTH_SECRET (so CI needs no generated secrets).
 */
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { DELIVER_EMAIL_CONSUMER, type IntegrationEvent } from '@nexuscore/contracts';
import { createLogger, type Logger } from '@nexuscore/observability';
import {
  configureServiceApp,
  consumeOnce,
  keyIdFor,
  type Listeners,
  REDIS_CLIENT,
  type Redis,
  startServiceListeners,
} from '@nexuscore/service-kit';

import { AppModule } from '../../app.module.js';
import { type CoreApiConfig, loadCoreApiConfig } from '../../config/core-api.config.js';
import { PrismaService } from '../../database/prisma.service.js';
import { createCoreSystemClient } from '../../database/tenant-client.js';
import { MODULE_MANIFESTS } from '../../modules/modules-registry/application/modules-registry.service.js';
import { BREACHED_PASSWORD_FETCH } from '../../modules/auth/auth.module.js';
import { AUTH_ROUTE_PREFIX_EXCLUDE } from '../../modules/auth/controllers/auth.controller.js';
import { createDeliverEmailHandler } from '../../modules/notifications/events/deliver-email.handler.js';
import { SmtpMailer } from '../../modules/notifications/infrastructure/smtp-mailer.adapter.js';
import { BillingStub } from './billing-stub.js';
import { secretFromUri, totp } from './totp.js';

export const silentLogger: Logger = createLogger({
  service: 'core-api',
  destination: new Writable({ write: (_c, _e, cb) => cb() }),
});

export function makeServiceKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKey,
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    kid: keyIdFor(privateKey),
  };
}

export interface TestCoreApi {
  app: NestExpressApplication;
  listeners: Listeners;
  base: string;
  internal: string;
  config: CoreApiConfig;
  prisma: PrismaService;
  redis: Redis;
  /** Stub of billing-service's internal entitlements API (BILLING_INTERNAL_URL). */
  billing: BillingStub;
  close(): Promise<void>;
}

export async function startCoreApi(
  env: Record<string, string> = {},
  options: {
    manifests?: readonly unknown[];
    serverModules?: readonly unknown[];
    /** Replaces the `fetch` of the breached-password check (tests never reach the network). */
    breachedFetch?: typeof fetch;
  } = {},
): Promise<TestCoreApi> {
  const coreKey = makeServiceKey();
  const billing = await BillingStub.start(coreKey.publicPem, coreKey.kid);
  const config = loadCoreApiConfig({
    ...process.env,
    PORT: '0',
    INTERNAL_PORT: '0',
    HOST: '127.0.0.1',
    SERVICE_PRIVATE_KEY: coreKey.privatePem,
    SERVICE_TRUSTED_KEYS: '{}',
    BETTER_AUTH_SECRET: randomBytes(32).toString('base64'),
    AUTH_RATE_LIMIT_ENABLED: 'false',
    BILLING_INTERNAL_URL: billing.url,
    ...env,
  });
  const builder = Test.createTestingModule({
    imports: [AppModule.forRoot(config, silentLogger, { serverModules: (options.serverModules ?? []) as never })],
  });
  // tests start with an empty registry (the production bundle has the real modules) unless they bring their own manifests
  builder.overrideProvider(MODULE_MANIFESTS).useValue(options.manifests ?? []);
  builder
    .overrideProvider(BREACHED_PASSWORD_FETCH)
    .useValue(options.breachedFetch ?? (async () => new Response('', { status: 503 })));
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureServiceApp(app, {
    config: { NODE_ENV: 'test', SWAGGER_ENABLED: 'true', APP_URL: config.APP_URL },
    logger: silentLogger,
    swagger: { title: 'core-api', description: 'test', version: '0' },
    globalPrefixExclude: [AUTH_ROUTE_PREFIX_EXCLUDE],
    trustedProxies: config.AUTH_TRUSTED_PROXIES,
  });
  const listeners = await startServiceListeners(app, { host: '127.0.0.1', port: 0, internalPort: 0 });
  return {
    app,
    listeners,
    base: `http://127.0.0.1:${listeners.publicPort}`,
    internal: `http://127.0.0.1:${listeners.internalPort}`,
    config,
    // test fixtures act as the platform: SYSTEM client (RLS bypass); RLS itself is proven in rls.int.test.ts
    prisma: createCoreSystemClient(app.get(PrismaService)),
    redis: app.get<Redis>(REDIS_CLIENT),
    billing,
    close: async () => {
      await listeners.close();
      await billing.close();
    },
  };
}

// ---- HTTP client with a cookie jar ------------------------------------------------------------

export interface HttpResult<T = unknown> {
  status: number;
  body: T;
  headers: Headers;
}

/** One browser-like client: keeps cookies, sends the trusted Origin (Better Auth CSRF/origin check). */
export class HttpClient {
  readonly cookies = new Map<string, string>();

  constructor(
    private readonly base: string,
    private readonly origin: string,
  ) {}

  get cookieHeader(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  /** Raw session cookie value (`<token>.<signature>`), if any. */
  get sessionCookie(): string | undefined {
    for (const [name, value] of this.cookies) if (name.endsWith('better-auth.session_token')) return value;
    return undefined;
  }

  clone(): HttpClient {
    const copy = new HttpClient(this.base, this.origin);
    for (const [k, v] of this.cookies) copy.cookies.set(k, v);
    return copy;
  }

  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<HttpResult<T>> {
    if (method === 'GET' || method === 'HEAD') body = undefined;
    const headers: Record<string, string> = { origin: this.origin, accept: 'application/json' };
    if (this.cookies.size) headers.cookie = this.cookieHeader;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [pair, ...attrs] = cookie.split(';');
      const eq = pair!.indexOf('=');
      const name = pair!.slice(0, eq).trim();
      const value = pair!.slice(eq + 1).trim();
      const expired = attrs.some((a) => /max-age=0/i.test(a)) || value === '';
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      /* not JSON */
    }
    return { status: res.status, body: parsed as T, headers: res.headers };
  }

  get<T = unknown>(path: string) {
    return this.request<T>('GET', path);
  }
  post<T = unknown>(path: string, body?: unknown) {
    return this.request<T>('POST', path, body ?? {});
  }
  patch<T = unknown>(path: string, body?: unknown) {
    return this.request<T>('PATCH', path, body ?? {});
  }
  put<T = unknown>(path: string, body?: unknown) {
    return this.request<T>('PUT', path, body ?? {});
  }
  delete<T = unknown>(path: string) {
    return this.request<T>('DELETE', path);
  }
}

export const uniqueEmail = (label: string) => `it-${label}-${randomUUID().slice(0, 8)}@Example.test`;
export const PASSWORD = 'correct-horse-battery-staple';

// ---- email delivery (same consumer code the worker runs) ---------------------------------------

export const mailpitUrl = () => process.env.TEST_MAILPIT_URL ?? 'http://127.0.0.1:8025';
export const smtpUrl = () => process.env.SMTP_URL ?? 'smtp://127.0.0.1:1025';

/**
 * Runs the worker's `notification.deliver-email` consumer (inbox + SMTP + scrub) for every PENDING email
 * event to `to`, then marks the rows DISPATCHED — the relay/queue hop is covered by the worker tests.
 */
export async function deliverPendingEmails(prisma: PrismaService, to: string): Promise<number> {
  const rows = await prisma.outboxEvent.findMany({
    where: {
      type: 'notification.email_requested',
      status: 'PENDING',
      payload: { path: ['payload', 'to'], equals: to.toLowerCase() },
    },
    orderBy: { createdAt: 'asc' },
  });
  const mailer = new SmtpMailer({ url: smtpUrl(), from: 'NexusCore Tests <tests@nexuscore.local>' });
  const handler = createDeliverEmailHandler(mailer);
  try {
    for (const row of rows) {
      const event = row.payload as unknown as IntegrationEvent;
      await consumeOnce(prisma, event, DELIVER_EMAIL_CONSUMER, (tx) => handler.handle(event, tx), { timeout: 30_000 });
      await prisma.outboxEvent.update({
        where: { id: row.id },
        data: { status: 'DISPATCHED', dispatchedAt: new Date() },
      });
    }
  } finally {
    await mailer.close();
  }
  return rows.length;
}

interface MailpitSummary {
  ID: string;
  Subject: string;
  To: { Address: string }[];
  Created: string;
}

/** Polls Mailpit for the newest message to `to` whose subject matches; returns its text body. */
export async function waitForEmail(
  to: string,
  subject: RegExp,
  timeoutMs = 10_000,
): Promise<{ subject: string; text: string; html: string }> {
  const deadline = Date.now() + timeoutMs;
  const address = to.toLowerCase();
  for (;;) {
    const res = await fetch(`${mailpitUrl()}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`);
    if (res.ok) {
      const { messages } = (await res.json()) as { messages: MailpitSummary[] };
      const hit = messages.find((m) => subject.test(m.Subject));
      if (hit) {
        const detail = (await (await fetch(`${mailpitUrl()}/api/v1/message/${hit.ID}`)).json()) as {
          Subject: string;
          Text: string;
          HTML: string;
        };
        return { subject: detail.Subject, text: detail.Text, html: detail.HTML };
      }
    }
    if (Date.now() > deadline) throw new Error(`no email "${subject}" to ${address} within ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

export const firstUrl = (text: string): string => {
  const match = /https?:\/\/\S+/.exec(text);
  if (!match) throw new Error('no URL in email');
  return match[0];
};

/** Signs up through Better Auth, then marks the email verified directly (for tests not about verification). */
export async function enrollTotp(
  client: HttpClient,
  password = PASSWORD,
): Promise<{ secret: string; backupCodes: string[] }> {
  const enable = await client.post<{ totpURI: string; backupCodes: string[] }>('/api/auth/two-factor/enable', {
    password,
  });
  if (enable.status !== 200) throw new Error(`2fa enable failed: ${enable.status} ${JSON.stringify(enable.body)}`);
  const secret = secretFromUri(enable.body.totpURI);
  const verify = await client.post('/api/auth/two-factor/verify-totp', { code: totp(secret) });
  if (verify.status !== 200) throw new Error(`2fa verify failed: ${verify.status} ${JSON.stringify(verify.body)}`);
  return { secret, backupCodes: enable.body.backupCodes };
}

/**
 * Signs up through Better Auth, then marks the email verified directly (for tests not about verification).
 * Platform-role users are enrolled in TOTP through the real endpoints (platform roles require 2FA, P11-4);
 * the secret is returned so a test can sign in again.
 */
export async function createVerifiedUser(
  api: TestCoreApi,
  label: string,
  extra: { platformRole?: 'USER' | 'PLATFORM_SUPPORT' | 'PLATFORM_ADMIN' } = {},
): Promise<{ client: HttpClient; email: string; userId: string; totpSecret?: string }> {
  const email = uniqueEmail(label);
  const client = new HttpClient(api.base, api.config.APP_URL);
  const signUp = await client.post<{ user: { id: string } }>('/api/auth/sign-up/email', {
    email,
    password: PASSWORD,
    name: `Test ${label}`,
  });
  if (signUp.status !== 200) throw new Error(`sign-up failed: ${signUp.status} ${JSON.stringify(signUp.body)}`);
  const userId = signUp.body.user.id;
  await api.prisma.user.update({
    where: { id: userId },
    data: { emailVerified: true, ...(extra.platformRole ? { platformRole: extra.platformRole } : {}) },
  });
  // verification email events of these users are not needed — drop them so a dev worker never sends them
  await api.prisma.outboxEvent.deleteMany({
    where: { type: 'notification.email_requested', payload: { path: ['payload', 'to'], equals: email.toLowerCase() } },
  });
  const signIn = await client.post('/api/auth/sign-in/email', { email, password: PASSWORD });
  if (signIn.status !== 200) throw new Error(`sign-in failed: ${signIn.status} ${JSON.stringify(signIn.body)}`);
  if (extra.platformRole && extra.platformRole !== 'USER') {
    const { secret } = await enrollTotp(client);
    return { client, email: email.toLowerCase(), userId, totpSecret: secret };
  }
  return { client, email: email.toLowerCase(), userId };
}
