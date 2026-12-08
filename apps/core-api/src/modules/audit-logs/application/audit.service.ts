/**
 * AuditService (P3-3): `record()` writes one append-only `audit_logs` row **inside the caller's business
 * transaction**, so an action and its audit entry commit or roll back together. Request metadata
 * (request id, IP, user agent) comes from the request context; metadata is shallow-redacted.
 */
import { Injectable } from '@nestjs/common';
import type { ActorType, AuditOutcome, Prisma } from '@nexuscore/db-core';
import { RequestContext } from '@nexuscore/service-kit';

import type { CoreTx } from '../../../database/transaction-host.js';
import { AuditLogRepository } from '../infrastructure/audit-log.repository.js';

export interface AuditActor {
  type: ActorType;
  userId?: string | null;
  membershipId?: string | null;
}

export interface AuditEntry {
  /** NULL → platform-level event. */
  organizationId: string | null;
  actor: AuditActor;
  /** `<domain>.<verb>`, e.g. `organization.created`. */
  action: string;
  outcome?: AuditOutcome;
  resource?: { type: string; id: string };
  /** `{ before?, after?, ... }` — never secrets (redacted defensively). */
  metadata?: Record<string, unknown>;
}

const SECRET_KEY = /pass(word)?|secret|token|authorization|cookie|api[-_]?key/i;

/** Replaces values of secret-looking keys (recursively) with "[redacted]". */
export function redactMetadata(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redactMetadata(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k,
      SECRET_KEY.test(k) ? '[redacted]' : redactMetadata(v, depth + 1),
    ]),
  );
}

@Injectable()
export class AuditService {
  constructor(private readonly repository: AuditLogRepository) {}

  async record(tx: CoreTx, entry: AuditEntry): Promise<{ id: string }> {
    const ctx = RequestContext.get();
    return this.repository.insert(tx, {
      organizationId: entry.organizationId,
      actorType: entry.actor.type,
      actorUserId: entry.actor.userId ?? null,
      actorMembershipId: entry.actor.membershipId ?? null,
      action: entry.action,
      outcome: entry.outcome ?? 'SUCCESS',
      resourceType: entry.resource?.type ?? null,
      resourceId: entry.resource?.id ?? null,
      ...(entry.metadata ? { metadata: redactMetadata(entry.metadata) as Prisma.InputJsonValue } : {}),
      ipAddress: ctx?.ipAddress ?? null,
      userAgent: ctx?.userAgent ?? null,
      requestId: ctx?.requestId ?? null,
    });
  }
}
