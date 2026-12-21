/**
 * `audit.retention-scan` (P7-1, DATABASE §8): deletes audit rows older than the retention window (default 400
 * days) in bounded batches. `audit_logs` is append-only (trigger); the purge transaction sets
 * `nexuscore.audit_purge = on`, which the trigger honours only for rows older than 365 days.
 */
import type { PrismaClient } from '@nexuscore/db-core';

export const AUDIT_RETENTION_SCAN_JOB = 'audit.retention-scan';

export async function purgeExpiredAuditLogs(
  db: PrismaClient,
  options: { retentionDays: number; batchSize: number; maxBatches?: number; now?: Date },
): Promise<{ deleted: number }> {
  const { retentionDays, batchSize, maxBatches = 20, now = new Date() } = options;
  if (retentionDays < 365) throw new Error('audit retention must be at least 365 days');
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  let deleted = 0;
  for (let i = 0; i < maxBatches; i++) {
    // interactive transaction (the system client does not take the array form): the purge flag is local to it
    const count = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('nexuscore.audit_purge', 'on', true)`;
      return tx.$executeRaw`DELETE FROM audit_logs WHERE id IN (
        SELECT id FROM audit_logs WHERE created_at < ${cutoff} ORDER BY created_at LIMIT ${batchSize})`;
    });
    deleted += count;
    if (count < batchSize) break;
  }
  return { deleted };
}
