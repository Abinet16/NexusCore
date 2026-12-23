/**
 * `@nexuscore/core-api/domain` — the core domain library imported by the worker (ARCHITECTURE §4.1, §5.3).
 * Only this entry point is exported from the package; HTTP controllers and main.ts stay private.
 */
export * from './domain/core-domain.module.js';
export type { Mailer, MailMessage, MailDeliveryResult } from './modules/notifications/domain/mailer.js';
export { SmtpMailer, type SmtpMailerOptions } from './modules/notifications/infrastructure/smtp-mailer.adapter.js';
export { renderEmail, type RenderedEmail } from './modules/notifications/domain/email-templates.js';
export { createDeliverEmailHandler } from './modules/notifications/events/deliver-email.handler.js';
export { enqueueEmail } from './modules/notifications/application/email-requests.js';
export { expirePendingInvitations, INVITATION_EXPIRE_SCAN_JOB } from './domain/jobs/invitation-expiry.js';
export { AUDIT_EXPORT_SCAN_JOB, processPendingAuditExports } from './domain/jobs/audit-export.js';
export { AUDIT_RETENTION_SCAN_JOB, purgeExpiredAuditLogs } from './domain/jobs/audit-retention.js';
export { AUTHZ_VERSION_SYNC_CONSUMER, createAuthzVersionSyncHandler } from './domain/authz-version-sync.handler.js';
export {
  AUDIT_INGEST_CONSUMER,
  auditIngestHandler,
  ENTITLEMENTS_MIRROR_CONSUMER,
  NOTIFICATION_INGEST_CONSUMER,
  createNotificationIngestHandler,
  notificationIngestHandler,
  entitlementsMirrorHandler,
} from './domain/billing-events.handlers.js';
export {
  MODULE_ENTITLEMENT_LOSS_CONSUMER,
  moduleEntitlementLossHandler,
} from './domain/module-entitlement-loss.handler.js';
