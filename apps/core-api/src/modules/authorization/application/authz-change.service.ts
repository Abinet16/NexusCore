/**
 * Unit of work for every change that affects authorization (AUTHORIZATION §7, DATABASE §10 "RBAC change"):
 *
 *   BEGIN
 *     UPDATE organizations SET authz_version = authz_version + 1   ← first: row lock serialises RBAC
 *                                                                     changes of the org (last-owner rules)
 *     <work(tx)>  RBAC rows + audit (+ other outbox events)
 *     outbox `authorization.changed` { organizationId, authzVersion } (durable backup of the Redis key)
 *   COMMIT
 *   SET authz:ver:{orgId} <authzVersion>                              ← billing principal caches follow
 */
import { Injectable } from '@nestjs/common';
import { type AuthorizationChangedEvent, EVENT_TYPES } from '@nexuscore/contracts';
import { writeOutboxEvent } from '@nexuscore/service-kit';

import { type CoreTx, TransactionHost } from '../../../database/transaction-host.js';
import { AuthzVersionRepository } from '../infrastructure/authorization.repository.js';
import { AuthzVersionPublisher } from './authz-version.publisher.js';

export interface AuthzChangeContext {
  tx: CoreTx;
  /** The org's authz_version after this change. */
  authzVersion: number;
}

@Injectable()
export class AuthzChangeService {
  constructor(
    private readonly transactions: TransactionHost,
    private readonly versions: AuthzVersionRepository,
    private readonly publisher: AuthzVersionPublisher,
  ) {}

  async run<R>(organizationId: string, work: (change: AuthzChangeContext) => Promise<R>): Promise<R> {
    let authzVersion = 0;
    const result = await this.transactions.run(async (tx) => {
      authzVersion = await this.versions.bump(tx, organizationId);
      const value = await work({ tx, authzVersion });
      await writeOutboxEvent<AuthorizationChangedEvent['type'], AuthorizationChangedEvent['payload']>(tx, {
        source: 'core-api',
        type: EVENT_TYPES.AUTHORIZATION_CHANGED,
        aggregateType: 'organization',
        aggregateId: organizationId,
        organizationId,
        payload: { organizationId, authzVersion },
      });
      return value;
    });
    await this.publisher.publish(organizationId, authzVersion);
    return result;
  }
}
