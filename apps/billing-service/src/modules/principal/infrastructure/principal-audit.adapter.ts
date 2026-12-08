import { Injectable } from '@nestjs/common';
import { type AuditRecordRequestedEvent, EVENT_TYPES } from '@nexuscore/contracts';
import { writeOutboxEvent } from '@nexuscore/service-kit';

import { PrismaService } from '../../../database/prisma.service.js';

/** Billing denials on `billing.manage` are reported to core's audit log via `audit.record_requested` (§10.7). */
@Injectable()
export class PrincipalAuditAdapter {
  constructor(private readonly prisma: PrismaService) {}

  async denied(input: { organizationId: string; userId: string; permission: string; method: string; route: string }) {
    await writeOutboxEvent<AuditRecordRequestedEvent['type'], AuditRecordRequestedEvent['payload']>(this.prisma, {
      source: 'billing-service',
      type: EVENT_TYPES.AUDIT_RECORD_REQUESTED,
      aggregateType: 'organization',
      aggregateId: input.organizationId,
      organizationId: input.organizationId,
      actor: { type: 'user', userId: input.userId },
      payload: {
        action: 'authorization.denied',
        outcome: 'denied',
        resourceType: 'permission',
        resourceId: input.permission,
        metadata: { permission: input.permission, method: input.method, route: input.route },
      },
    });
  }
}
