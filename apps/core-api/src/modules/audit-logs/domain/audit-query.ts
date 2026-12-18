/**
 * Pure helpers of the audit query API (P7-1): filter → Prisma `where`, keyset cursor codec, row → view mapper
 * and CSV serialisation. Shared by the HTTP API and the worker's export job.
 */
import type { AuditLogEntry, AuditLogFilter } from '@nexuscore/contracts';
import type { AuditLog, Prisma } from '@nexuscore/db-core';
import { AppException } from '@nexuscore/service-kit';

import { redactMetadata } from './redact.js';

export interface AuditCursor {
  createdAt: Date;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const encodeAuditCursor = (row: { createdAt: Date; id: string }): string =>
  Buffer.from(JSON.stringify({ createdAt: row.createdAt.toISOString(), id: row.id })).toString('base64url');

/** Opaque cursor = base64url `{ createdAt, id }`; anything else → 400 VALIDATION_FAILED. */
export function decodeAuditCursor(cursor: string): AuditCursor {
  const invalid = () =>
    new AppException('VALIDATION_FAILED', 'Request validation failed.', {
      details: [{ field: 'cursor', code: 'invalid_cursor', message: 'is not a valid cursor' }],
    });
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<string, unknown>;
    const createdAt = new Date(String(parsed.createdAt));
    if (Number.isNaN(createdAt.getTime()) || typeof parsed.id !== 'string' || !UUID.test(parsed.id)) throw invalid();
    return { createdAt, id: parsed.id.toLowerCase() };
  } catch (error) {
    throw error instanceof AppException ? error : invalid();
  }
}

/** `organizationId`: a string scopes to that org; `undefined` = platform-wide (admin API only). */
export function buildAuditWhere(
  organizationId: string | undefined,
  filter: AuditLogFilter,
  cursor?: AuditCursor,
): Prisma.AuditLogWhereInput {
  const and: Prisma.AuditLogWhereInput[] = [];
  if (organizationId) and.push({ organizationId });
  if (filter.action)
    and.push({
      action: filter.action.endsWith('*')
        ? { startsWith: filter.action.slice(0, -1) }
        : { equals: filter.action },
    });
  if (filter.actorUserId) and.push({ actorUserId: filter.actorUserId.toLowerCase() });
  if (filter.resourceType) and.push({ resourceType: filter.resourceType });
  if (filter.resourceId) and.push({ resourceId: filter.resourceId });
  if (filter.outcome) and.push({ outcome: filter.outcome.toUpperCase() as 'SUCCESS' | 'DENIED' | 'FAILURE' });
  if (filter.from) and.push({ createdAt: { gte: filter.from } });
  if (filter.to) and.push({ createdAt: { lte: filter.to } });
  if (cursor)
    and.push({
      OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }],
    });
  return and.length ? { AND: and } : {};
}

export const AUDIT_ORDER_BY: Prisma.AuditLogOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];

export function toAuditLogEntry(row: AuditLog): AuditLogEntry {
  return {
    id: row.id,
    organizationId: row.organizationId,
    actorType: row.actorType.toLowerCase() as AuditLogEntry['actorType'],
    actorUserId: row.actorUserId,
    actorMembershipId: row.actorMembershipId,
    action: row.action,
    outcome: row.outcome.toLowerCase() as AuditLogEntry['outcome'],
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    metadata: row.metadata === null ? null : (redactMetadata(row.metadata) as Record<string, unknown>),
    ipAddress: row.ipAddress,
    userAgent: row.userAgent,
    requestId: row.requestId,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---- CSV ------------------------------------------------------------------------------------------

export const AUDIT_CSV_COLUMNS = [
  'id',
  'createdAt',
  'organizationId',
  'actorType',
  'actorUserId',
  'action',
  'outcome',
  'resourceType',
  'resourceId',
  'requestId',
  'ipAddress',
  'metadata',
] as const;

/** RFC 4180 quoting plus spreadsheet formula-injection neutralisation (leading = + - @ TAB CR). */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const auditCsvHeader = (): string => `${AUDIT_CSV_COLUMNS.join(',')}\r\n`;

export function auditCsvRow(entry: AuditLogEntry): string {
  return `${AUDIT_CSV_COLUMNS.map((c) => csvCell(entry[c])).join(',')}\r\n`;
}
