/**
 * `audit.export-scan` (P7-1): claims PENDING `audit_exports` (FOR UPDATE SKIP LOCKED), streams the filtered
 * audit rows in keyset batches into `<dir>/<organizationId>/<exportId>.csv` and records the outcome.
 * PROCESSING rows abandoned by a crashed worker are re-queued after `staleMinutes`.
 */
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';

import { auditLogFilterSchema } from '@nexuscore/contracts';
import type { PrismaClient } from '@nexuscore/db-core';

import {
  AUDIT_ORDER_BY,
  auditCsvHeader,
  auditCsvRow,
  buildAuditWhere,
  toAuditLogEntry,
} from '../../modules/audit-logs/domain/audit-query.js';

export const AUDIT_EXPORT_SCAN_JOB = 'audit.export-scan';
const READ_BATCH = 1000;

export interface AuditExportOptions {
  dir: string;
  /** Exports claimed per run. */
  batchSize?: number;
  /** Hard cap on rows per export (the export fails beyond it). */
  maxRows?: number;
  staleMinutes?: number;
}

export async function processPendingAuditExports(
  db: PrismaClient,
  options: AuditExportOptions,
): Promise<{ completed: number; failed: number }> {
  const { dir, batchSize = 5, maxRows = 100_000, staleMinutes = 15 } = options;
  await db.$executeRaw`UPDATE audit_exports SET status = 'PENDING' WHERE status = 'PROCESSING'
    AND started_at < now() - make_interval(mins => ${staleMinutes}::int)`;
  const result = { completed: 0, failed: 0 };
  for (let i = 0; i < batchSize; i++) {
    const claimed = await db.$queryRaw<{ id: string }[]>`
      UPDATE audit_exports SET status = 'PROCESSING', started_at = now()
      WHERE id = (SELECT id FROM audit_exports WHERE status = 'PENDING' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id`;
    const id = claimed[0]?.id;
    if (!id) break;
    const ok = await renderExport(db, id, dir, maxRows);
    result[ok ? 'completed' : 'failed']++;
  }
  return result;
}

async function renderExport(db: PrismaClient, id: string, dir: string, maxRows: number): Promise<boolean> {
  const exportRow = await db.auditExport.findUniqueOrThrow({ where: { id } });
  const relative = `${exportRow.organizationId}/${id}.csv`;
  const file = path.join(dir, relative);
  try {
    const filter = auditLogFilterSchema.parse(exportRow.filters);
    await mkdir(path.dirname(file), { recursive: true });
    const out = createWriteStream(file, { encoding: 'utf8' });
    const write = async (chunk: string) => {
      if (!out.write(chunk)) await once(out, 'drain');
    };
    let rows = 0;
    try {
      await write(auditCsvHeader());
      let cursor: { createdAt: Date; id: string } | undefined;
      for (;;) {
        const batch = await db.auditLog.findMany({
          where: buildAuditWhere(exportRow.organizationId, filter, cursor),
          orderBy: AUDIT_ORDER_BY,
          take: READ_BATCH,
        });
        for (const row of batch) await write(auditCsvRow(toAuditLogEntry(row)));
        rows += batch.length;
        if (rows > maxRows) throw new Error(`export exceeds the maximum of ${maxRows} rows; narrow the filters`);
        const last = batch.at(-1);
        if (batch.length < READ_BATCH || !last) break;
        cursor = { createdAt: last.createdAt, id: last.id };
      }
    } finally {
      out.end();
      await once(out, 'close');
    }
    await db.auditExport.update({
      where: { id },
      data: { status: 'COMPLETED', filePath: relative, rowCount: rows, completedAt: new Date(), error: null },
    });
    return true;
  } catch (error) {
    await rm(file, { force: true }).catch(() => undefined);
    await db.auditExport.update({
      where: { id },
      data: {
        status: 'FAILED',
        error: String((error as Error).message ?? error).slice(0, 500),
        completedAt: new Date(),
      },
    });
    return false;
  }
}
