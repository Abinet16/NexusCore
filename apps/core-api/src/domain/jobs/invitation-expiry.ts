/**
 * `invitation.expire-scan` (worker queue `tenancy`, ARCHITECTURE §9): moves PENDING invitations past
 * `expires_at` to EXPIRED in batches (`FOR UPDATE SKIP LOCKED` — safe with several worker replicas) and
 * writes one SYSTEM audit row per invitation in the same transaction. Acceptance already refuses expired
 * tokens on its own (410); this job keeps statuses, lists and the pending-invitations gauge accurate.
 */
import type { PrismaClient } from '@nexuscore/db-core';

export const INVITATION_EXPIRE_SCAN_JOB = 'invitation.expire-scan' as const;

export async function expirePendingInvitations(
  db: Pick<PrismaClient, '$transaction'>,
  now: Date = new Date(),
  batchSize = 500,
): Promise<number> {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string; organization_id: string; email: string; expires_at: Date }[]>`
      UPDATE invitations SET status = 'EXPIRED'::invitation_status, updated_at = now()
      WHERE id IN (
        SELECT id FROM invitations
        WHERE status = 'PENDING'::invitation_status AND expires_at <= ${now}
        ORDER BY expires_at
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED)
      RETURNING id, organization_id, email, expires_at`;
    if (rows.length > 0)
      await tx.auditLog.createMany({
        data: rows.map((r) => ({
          organizationId: r.organization_id,
          actorType: 'SYSTEM' as const,
          action: 'invitation.expired',
          outcome: 'SUCCESS' as const,
          resourceType: 'invitation',
          resourceId: r.id,
          metadata: { email: r.email, expiresAt: r.expires_at.toISOString(), source: INVITATION_EXPIRE_SCAN_JOB },
        })),
      });
    return rows.length;
  });
}
