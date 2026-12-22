/**
 * Audit trail of two-factor events (P11-4). Written from Better Auth hooks, i.e. after the plugin committed
 * its own change, in a separate transaction; a failing audit write is logged (never swallows the auth result).
 * Metadata never contains codes or secrets.
 */
import { Inject, Injectable } from '@nestjs/common';
import type { Logger } from '@nexuscore/observability';
import { LOGGER } from '@nexuscore/service-kit';

import { TransactionHost } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';

export type TwoFactorAuditAction =
  | 'user.two_factor_enrollment_started'
  | 'user.two_factor_enabled'
  | 'user.two_factor_disabled'
  | 'user.two_factor_backup_codes_regenerated'
  | 'user.two_factor_backup_code_used';

@Injectable()
export class TwoFactorAuditService {
  constructor(
    private readonly transactions: TransactionHost,
    private readonly audit: AuditService,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async record(userId: string, action: TwoFactorAuditAction, metadata?: Record<string, unknown>): Promise<void> {
    try {
      await this.transactions.run((tx) =>
        this.audit.record(tx, {
          organizationId: null,
          actor: { type: 'USER', userId },
          action,
          resource: { type: 'user', id: userId },
          ...(metadata ? { metadata } : {}),
        }),
      );
    } catch (error) {
      this.logger.error({ err: error, action, userId }, 'failed to audit two-factor event');
    }
  }
}
