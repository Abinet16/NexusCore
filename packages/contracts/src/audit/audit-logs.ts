/**
 * Audit log contracts (docs/API-CONTRACTS.md §6.13, §6.16). Query schemas are strict (unknown keys → 400).
 * `action` is an exact action or a prefix when it ends with `*` (e.g. `billing.*`).
 */
import { z } from 'zod';

import { CURSOR_LIMIT_DEFAULT, CURSOR_LIMIT_MAX } from '../api/pagination.js';

export const AUDIT_OUTCOMES = ['success', 'denied', 'failure'] as const;
export type AuditOutcomeValue = (typeof AUDIT_OUTCOMES)[number];

export const AUDIT_ACTOR_TYPES = ['user', 'platform_admin', 'system', 'webhook'] as const;

export const AUDIT_RETENTION_DAYS_DEFAULT = 400;

const auditActionFilter = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[a-z][a-z0-9_.-]*\*?$/i, 'must be an action or an action prefix ending with *');

const isoDate = z.iso.datetime({ offset: true }).transform((v) => new Date(v));

const auditFilterShape = {
  action: auditActionFilter.optional(),
  actorUserId: z.uuid().optional(),
  resourceType: z.string().trim().min(1).max(100).optional(),
  resourceId: z.string().trim().min(1).max(200).optional(),
  outcome: z.enum(AUDIT_OUTCOMES).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
};

const rangeCheck = (v: { from?: Date | undefined; to?: Date | undefined }) => !v.from || !v.to || v.from <= v.to;
const rangeIssue = { message: '`from` must not be after `to`', path: ['from'] };

/** Filters shared by the list and the export request. */
export const auditLogFilterSchema = z.strictObject(auditFilterShape).refine(rangeCheck, rangeIssue);
export type AuditLogFilter = z.infer<typeof auditLogFilterSchema>;

/** GET /orgs/:orgId/audit-logs [cursor] */
export const listAuditLogsQuerySchema = z
  .strictObject({
    ...auditFilterShape,
    limit: z.coerce.number().int().min(1).max(CURSOR_LIMIT_MAX).default(CURSOR_LIMIT_DEFAULT),
    cursor: z.string().min(1).max(512).optional(),
  })
  .refine(rangeCheck, rangeIssue);
export type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuerySchema>;

/** GET /admin/audit-logs [cursor] — platform-wide, optionally narrowed to one organization. */
export const adminListAuditLogsQuerySchema = z
  .strictObject({
    ...auditFilterShape,
    organizationId: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(CURSOR_LIMIT_MAX).default(CURSOR_LIMIT_DEFAULT),
    cursor: z.string().min(1).max(512).optional(),
  })
  .refine(rangeCheck, rangeIssue);
export type AdminListAuditLogsQuery = z.infer<typeof adminListAuditLogsQuerySchema>;

/** POST /orgs/:orgId/audit-logs/exports — same filters, in the body. */
export const createAuditExportRequestSchema = auditLogFilterSchema;

export interface AuditLogEntry {
  id: string;
  organizationId: string | null;
  actorType: (typeof AUDIT_ACTOR_TYPES)[number];
  actorUserId: string | null;
  actorMembershipId: string | null;
  action: string;
  outcome: AuditOutcomeValue;
  resourceType: string | null;
  resourceId: string | null;
  metadata: Record<string, unknown> | null;
  ipAddress: string | null;
  userAgent: string | null;
  requestId: string | null;
  createdAt: string;
}

export const AUDIT_EXPORT_STATUSES = ['pending', 'processing', 'completed', 'failed'] as const;
export type AuditExportStatus = (typeof AUDIT_EXPORT_STATUSES)[number];

export interface AuditExportView {
  id: string;
  status: AuditExportStatus;
  format: 'csv';
  filters: Record<string, unknown>;
  rowCount: number | null;
  createdAt: string;
  completedAt: string | null;
  /** Relative API path, present once `completed`. */
  downloadPath: string | null;
}
