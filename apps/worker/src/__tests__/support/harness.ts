/**
 * Worker integration-test helpers: an in-process worker (unique BullMQ prefix), Mailpit polling, a
 * cookie-keeping HTTP client and a real core-api child process (built `dist/main.js`).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createLogger, type Logger } from '@nexuscore/observability';

import { loadWorkerConfig } from '../../config/worker.config.js';
import { QueueWorkersService } from '../../queues/queue-workers.service.js';
import { OUTBOX_QUEUES } from '../../queues/queues.js';
import { WorkerModule, type WorkerModuleOptions } from '../../worker.module.js';

export const silentLogger: Logger = createLogger({
  service: 'worker',
  destination: new Writable({ write: (_c, _e, cb) => cb() }),
});

export async function waitFor<T>(what: string, probe: () => Promise<T | undefined>, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

export interface TestWorker {
  app: NestExpressApplication;
  prefix: string;
  close(): Promise<void>;
}

/** Starts the real WorkerModule (relays + consumers) under a unique queue prefix; close() obliterates its queues. */
export async function startWorker(options: WorkerModuleOptions = {}): Promise<TestWorker> {
  const prefix = `test-${randomUUID().slice(0, 8)}`;
  const config = loadWorkerConfig({
    ...process.env,
    HEALTH_PORT: '0',
    HOST: '127.0.0.1',
    QUEUE_PREFIX: prefix,
    OUTBOX_RELAY_INTERVAL_MS: '200',
  });
  const app = await NestFactory.create<NestExpressApplication>(WorkerModule.forRoot(config, silentLogger, options), {
    logger: false,
  });
  await app.listen(0, '127.0.0.1');
  await app.get(QueueWorkersService).ready();
  return {
    app,
    prefix,
    close: async () => {
      await app.close();
      const { Queue } = await import('bullmq');
      const names = [
        ...Object.values(OUTBOX_QUEUES),
        'events.core',
        'events.billing',
        'events.notifications',
        'tenancy',
        'billing.lifecycle',
      ];
      for (const name of names) {
        const q = new Queue(name, { connection: { url: process.env.REDIS_URL, maxRetriesPerRequest: null }, prefix });
        await q.obliterate({ force: true });
        await q.close();
      }
    },
  };
}

// ---- Mailpit -------------------------------------------------------------------------------------

export const mailpitUrl = () => process.env.TEST_MAILPIT_URL ?? 'http://127.0.0.1:8025';

interface MailpitSummary {
  ID: string;
  Subject: string;
}

/** All Mailpit messages to `to` (newest first). */
export async function mailsTo(to: string): Promise<{ id: string; subject: string; text: string }[]> {
  const res = await fetch(`${mailpitUrl()}/api/v1/search?query=${encodeURIComponent(`to:"${to.toLowerCase()}"`)}`);
  if (!res.ok) throw new Error(`mailpit search failed: ${res.status}`);
  const { messages } = (await res.json()) as { messages: MailpitSummary[] };
  return Promise.all(
    messages.map(async (m) => {
      const detail = (await (await fetch(`${mailpitUrl()}/api/v1/message/${m.ID}`)).json()) as { Text: string };
      return { id: m.ID, subject: m.Subject, text: detail.Text };
    }),
  );
}

export const firstUrl = (text: string): URL => {
  const match = /https?:\/\/\S+/.exec(text);
  if (!match) throw new Error('no URL in email');
  return new URL(match[0]);
};

// ---- HTTP client with cookies --------------------------------------------------------------------

export class Browser {
  private readonly cookies = new Map<string, string>();

  constructor(
    private readonly base: string,
    private readonly origin: string,
  ) {}

  async request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T; headers: Headers }> {
    const headers: Record<string, string> = { origin: this.origin };
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    for (const cookie of res.headers.getSetCookie()) {
      const pair = cookie.split(';')[0]!;
      const eq = pair.indexOf('=');
      const value = pair.slice(eq + 1);
      if (value) this.cookies.set(pair.slice(0, eq), value);
      else this.cookies.delete(pair.slice(0, eq));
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
}

// ---- core-api child process ------------------------------------------------------------------------

export interface CoreApiProcess {
  base: string;
  appUrl: string;
  child: ChildProcess;
  stop(): Promise<void>;
}

/**
 * Starts the built core-api (`apps/core-api/dist/main.js`, cwd = its package so it loads its own .env)
 * on ephemeral ports with ephemeral secrets; resolves once it logged "service listening".
 */
export async function startCoreApiProcess(): Promise<CoreApiProcess> {
  const dir = dirname(require.resolve('@nexuscore/core-api/package.json'));
  const { privateKey } = generateKeyPairSync('ed25519');
  const appUrl = 'http://localhost:3000';
  const child = spawn(process.execPath, [join(dir, 'dist/main.js')], {
    cwd: dir,
    env: {
      PATH: process.env.PATH ?? '',
      NODE_ENV: 'test',
      SERVICE_NAME: 'core-api',
      HOST: '127.0.0.1',
      PORT: '0',
      INTERNAL_PORT: '0',
      APP_URL: appUrl,
      LOG_LEVEL: 'info',
      OTEL_EXPORTER_OTLP_ENDPOINT: '',
      SERVICE_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      SERVICE_TRUSTED_KEYS: '{}',
      BETTER_AUTH_SECRET: randomBytes(32).toString('base64'),
      AUTH_RATE_LIMIT_ENABLED: 'false',
      ...(process.env.CORE_DATABASE_URL ? { CORE_DATABASE_URL: process.env.CORE_DATABASE_URL } : {}),
      ...(process.env.REDIS_URL ? { REDIS_URL: process.env.REDIS_URL } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stderr: string[] = [];
  child.stderr!.on('data', (chunk: Buffer) => stderr.push(chunk.toString()));
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`core-api did not start: ${stderr.join('')}`)), 30_000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`core-api exited with ${code}: ${stderr.join('')}`));
    });
    createInterface({ input: child.stdout! }).on('line', (line) => {
      try {
        const entry = JSON.parse(line) as { msg?: string; publicPort?: number };
        if (entry.msg === 'service listening' && entry.publicPort) {
          clearTimeout(timer);
          resolve(entry.publicPort);
        }
      } catch {
        /* non-JSON output */
      }
    });
  });
  child.removeAllListeners('exit');
  return {
    base: `http://127.0.0.1:${port}`,
    appUrl,
    child,
    stop: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once('exit', () => resolve());
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
      }),
  };
}
