/**
 * Worker configuration (ARCHITECTURE §9, §12), validated at boot. The worker has no public API: its
 * only listener is the health endpoint (:4400). It connects to Postgres with BOTH runtime roles
 * (core domain → `nexus_core`, billing domain → `nexus_billing`) through the domain libraries.
 * Service-token keys / internal URLs (already in .env.example) are validated once the worker calls
 * internal APIs (P5).
 */
import { baseServiceEnv, loadConfig } from '@nexuscore/service-kit';
import { applyFakeProviderRules, fakeProviderEnv } from '@nexuscore/billing-service/domain';
import { z } from 'zod';

const port = z.coerce.number().int().min(0).max(65_535);
const positiveInt = (fallback: number, max: number) => z.coerce.number().int().min(1).max(max).default(fallback);
const postgresUrl = z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// URL');

export const workerEnv = baseServiceEnv
  .pick({ NODE_ENV: true, HOST: true, REDIS_URL: true, LOG_LEVEL: true, OTEL_EXPORTER_OTLP_ENDPOINT: true })
  .extend({
    SERVICE_NAME: z.literal('worker').default('worker'),
    HEALTH_PORT: port.default(4400),
    CORE_DATABASE_URL: postgresUrl,
    BILLING_DATABASE_URL: postgresUrl,
    /** BullMQ key prefix (Redis keys `<prefix>:<queue>:*`). */
    QUEUE_PREFIX: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .default('bull'),
    /** Outbox relay poll interval (repeatable job on `outbox.core` / `outbox.billing`). */
    OUTBOX_RELAY_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(1000),
    OUTBOX_RELAY_BATCH_SIZE: positiveInt(100, 1000),
    /** After this many failed publish attempts an outbox row becomes FAILED (alerting, manual replay). */
    OUTBOX_MAX_ATTEMPTS: positiveInt(10, 100),
    EVENT_CONSUMER_CONCURRENCY: positiveInt(10, 100),
    /** Transactional email (P3-2): SMTP relay URL (local: Mailpit smtp://127.0.0.1:1025) and From header. */
    SMTP_URL: z.string().regex(/^smtps?:\/\//, 'must be an smtp:// or smtps:// URL'),
    MAIL_FROM: z.string().min(3).default('NexusCore <no-reply@nexuscore.local>'),
    /** Public web origin for links in notification emails (same value as core-api's APP_URL). */
    APP_URL: z.url().default('http://localhost:3000'),
    /** Concurrency of the `events.notifications` (email delivery) consumer. */
    NOTIFICATION_CONSUMER_CONCURRENCY: positiveInt(5, 50),
    /** Local directory where `invoice.render-pdf` stores rendered invoice PDFs (MinIO is a stub). */
    INVOICE_PDF_DIR: z.string().min(1).default('./var/invoices'),
    /** Audit (P7-1): export CSV directory (same value as core-api's AUDIT_EXPORT_DIR), export scan, 400-day retention purge. */
    AUDIT_EXPORT_DIR: z.string().min(1).default('./var/audit-exports'),
    AUDIT_EXPORT_SCAN_INTERVAL_MS: z.coerce.number().int().min(1000).max(3_600_000).default(10_000),
    AUDIT_EXPORT_MAX_ROWS: positiveInt(100_000, 1_000_000),
    AUDIT_RETENTION_DAYS: z.coerce.number().int().min(365).max(3650).default(400),
    AUDIT_RETENTION_BATCH_SIZE: positiveInt(1000, 10_000),
    AUDIT_RETENTION_SCAN_INTERVAL_MS: z.coerce.number().int().min(1000).max(86_400_000).default(3_600_000),
    /** `tenancy` queue: interval of `invitation.expire-scan` (PENDING → EXPIRED past expires_at). */
    INVITATION_EXPIRY_SCAN_INTERVAL_MS: z.coerce.number().int().min(1000).max(86_400_000).default(300_000),
    /** `billing.lifecycle` queue: interval of the subscription / override scans (BILLING §7). */
    BILLING_LIFECYCLE_SCAN_INTERVAL_MS: z.coerce.number().int().min(1000).max(86_400_000).default(300_000),
    /** `billing.provisioning-scan` (ARCHITECTURE §7): repair of orgs without a provisioned billing account. */
    BILLING_USAGE_FLUSH_INTERVAL_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
    /** `billing.lifecycle` queue: renewal invoices (`subscription.renewal-scan`), created this many hours before period end. */
    BILLING_RENEWAL_SCAN_INTERVAL_MS: z.coerce.number().int().min(1000).max(86_400_000).default(300_000),
    BILLING_RENEWAL_LEAD_HOURS: z.coerce.number().int().min(0).max(720).default(1),
    /** `invoice.collect-scan`: off-session charge attempts of open renewal invoices (day 0, +1, +3, +5 after due). */
    BILLING_COLLECT_SCAN_INTERVAL_MS: z.coerce.number().int().min(1000).max(86_400_000).default(300_000),
    /** `payment.reconcile-scan`: in-flight payments older than BILLING_RECONCILE_MIN_AGE_MINUTES are verified at the provider. */
    BILLING_RECONCILE_SCAN_INTERVAL_MS: z.coerce.number().int().min(1000).max(86_400_000).default(900_000),
    BILLING_RECONCILE_MIN_AGE_MINUTES: z.coerce.number().int().min(1).max(1440).default(10),
    /** Max subscriptions / invoices / payments handled per scan run. */
    BILLING_SCAN_BATCH_SIZE: positiveInt(100, 1000),
    /** Payment providers (same variables as billing-service; the worker verifies and charges through them). */
    STRIPE_SECRET_KEY: z.string().optional(),
    STRIPE_WEBHOOK_SECRET: z.string().optional(),
    CHAPA_SECRET_KEY: z.string().optional(),
    CHAPA_WEBHOOK_SECRET: z.string().optional(),
    ARIFPAY_API_KEY: z.string().optional(),
    ARIFPAY_WEBHOOK_SECRET: z.string().optional(),
    ARIFPAY_BENEFICIARY_ACCOUNT: z
      .string()
      .optional()
      .transform((v) => v || undefined),
    ARIFPAY_BENEFICIARY_BANK: z
      .string()
      .optional()
      .transform((v) => v || undefined),
    // FakePaymentProvider: opt-in, never in production (same rules as billing-service)
    ...fakeProviderEnv,
    BILLING_PROVISIONING_SCAN_INTERVAL_MS: z.coerce.number().int().min(1000).max(86_400_000).default(3_600_000),
  })
  .transform((config, ctx) => applyFakeProviderRules(config, ctx));

export type WorkerConfig = z.infer<typeof workerEnv>;

export const loadWorkerConfig = (env: NodeJS.ProcessEnv = process.env): WorkerConfig => loadConfig(workerEnv, env);
