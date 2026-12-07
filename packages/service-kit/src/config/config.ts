/**
 * Zod-validated configuration (ARCHITECTURE §12, SECURITY §3.5): services refuse to boot with
 * missing/invalid settings. `baseServiceEnv` holds the variables every HTTP service shares; each
 * service extends it with its own (database URL, peer internal URL, secrets).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { type DynamicModule, Inject, Module } from '@nestjs/common';
import { SERVICE_NAMES } from '@nexuscore/contracts';
import { z } from 'zod';

const booleanString = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const port = z.coerce.number().int().min(0).max(65_535);

export const baseServiceEnv = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SERVICE_NAME: z.enum(SERVICE_NAMES),
  PORT: port,
  INTERNAL_PORT: port,
  /** Bind address for both listeners (containers: 0.0.0.0). */
  HOST: z.string().min(1).default('0.0.0.0'),
  /**
   * Optional bind address for the internal listener only (default: HOST). In Compose it is a hostname
   * that resolves to the container's address on the `internal` network, so INTERNAL_PORT is not
   * reachable from the `edge` network (ARCHITECTURE §13).
   */
  INTERNAL_HOST: z.string().min(1).optional(),
  APP_URL: z.url(),
  REDIS_URL: z.string().regex(/^rediss?:\/\//, 'must be a redis:// or rediss:// URL'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SERVICE_PRIVATE_KEY: z.string().min(1, 'run `pnpm keys:generate` (writes .env.local)'),
  SERVICE_KEY_ID: z.string().min(1).optional(),
  SERVICE_TRUSTED_KEYS: z.string().default('{}'),
  INTERNAL_TLS_ENABLED: booleanString,
  OTEL_EXPORTER_OTLP_ENDPOINT: z.union([z.url(), z.literal('')]).optional(),
  /** Swagger UI at /api/docs (default: on outside production). */
  SWAGGER_ENABLED: z.enum(['true', 'false']).optional(),
});

export type BaseServiceConfig = z.infer<typeof baseServiceEnv>;

export class ConfigValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigValidationError';
  }
}

/** Validates `env` against `schema`; error messages name variables but never echo their values. */
export function loadConfig<S extends z.ZodType>(schema: S, env: NodeJS.ProcessEnv = process.env): z.infer<S> {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new ConfigValidationError(result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  }
  return result.data;
}

/**
 * Loads `<dir>/.env.local` then `<dir>/.env` into process.env. Variables already set (real environment,
 * CI, containers) always win; `.env.local` (generated keys, personal overrides) wins over `.env`.
 */
export function loadEnvFiles(dir: string = process.cwd()): void {
  for (const file of ['.env.local', '.env']) {
    const path = join(dir, file);
    if (existsSync(path)) process.loadEnvFile(path);
  }
}

export const SERVICE_CONFIG = Symbol.for('nexuscore.config');
/** `constructor(@InjectConfig() config: CoreApiConfig)` */
export const InjectConfig = (): ParameterDecorator => Inject(SERVICE_CONFIG);

@Module({})
export class ServiceConfigModule {
  // Any validated config object (HTTP services extend BaseServiceConfig; the worker has its own shape).
  static forRoot<T extends object>(config: T): DynamicModule {
    return {
      module: ServiceConfigModule,
      global: true,
      providers: [{ provide: SERVICE_CONFIG, useValue: Object.freeze({ ...config }) }],
      exports: [SERVICE_CONFIG],
    };
  }
}
