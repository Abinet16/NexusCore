/**
 * Unit of work for every change that affects an organization's entitlements (BILLING §6.2; mirrors core's
 * AuthzChangeService):
 *
 *   BEGIN
 *     SELECT … FROM billing_accounts WHERE organization_id = ? FOR UPDATE   ← serialises changes per org
 *     before = enabled features
 *     <work(tx)>    subscription rows + subscription_events + audit / domain outbox events
 *     after  = enabled features
 *     UPDATE billing_accounts SET entitlements_version = entitlements_version + 1
 *     outbox `entitlements.changed` { version, lostFeatures, gainedFeatures }
 *   COMMIT
 *   SET ent:ver:{orgId} (if greater)          ← core sees the new version on its next request
 */
import { Injectable } from '@nestjs/common';
import { type EntitlementsChangedEvent, EVENT_TYPES } from '@nexuscore/contracts';
import { AppException, writeOutboxEvent } from '@nexuscore/service-kit';

import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BillingTransactionHost } from '../../../domain/tokens.js';
import { type BillingActor, eventActorOf } from '../../shared/billing-actor.js';
import { diffFeatures } from '../domain/entitlement-resolver.js';
import { EntitlementsVersionPublisher } from '../infrastructure/entitlements-version.adapter.js';
import { EntitlementsRepository } from '../infrastructure/entitlements.repository.js';
import { EntitlementsService } from './entitlements.service.js';

export class AccountNotProvisionedError extends AppException {
  constructor(organizationId: string) {
    super('CONFLICT', 'The billing account of this organization is not provisioned yet. Retry shortly.', {
      meta: { rule: 'account_not_provisioned', organizationId },
    });
  }
}

export interface EntitlementChangeResult<R> {
  result: R;
  version: number;
  lostFeatures: string[];
  gainedFeatures: string[];
}

@Injectable()
export class EntitlementChangeService {
  constructor(
    private readonly transactions: BillingTransactionHost,
    private readonly repo: EntitlementsRepository,
    private readonly entitlements: EntitlementsService,
    private readonly publisher: EntitlementsVersionPublisher,
  ) {}

  async run<R>(
    organizationId: string,
    actor: BillingActor,
    work: (tx: BillingDbTransaction) => Promise<R>,
  ): Promise<EntitlementChangeResult<R>> {
    const outcome = await this.transactions.run((tx) => this.inTransaction(tx, organizationId, actor, work), {
      timeout: 15_000,
    });
    await this.publisher.publish(organizationId, outcome.version);
    return outcome;
  }

  /** Same unit of work inside a caller-owned transaction (event consumers); the caller publishes `ent:ver`. */
  async inTransaction<R>(
    tx: BillingDbTransaction,
    organizationId: string,
    actor: BillingActor,
    work: (tx: BillingDbTransaction) => Promise<R>,
  ): Promise<EntitlementChangeResult<R>> {
    const account = await this.repo.lockAccount(tx, organizationId);
    if (!account) throw new AccountNotProvisionedError(organizationId);
    const before = await this.entitlements.enabledFeatureKeys(tx, organizationId);
    const result = await work(tx);
    const after = await this.entitlements.enabledFeatureKeys(tx, organizationId);
    const version = await this.repo.bumpVersion(tx, organizationId);
    const { lost, gained } = diffFeatures(before, after);
    await writeOutboxEvent<EntitlementsChangedEvent['type'], EntitlementsChangedEvent['payload']>(tx, {
      source: 'billing-service',
      type: EVENT_TYPES.ENTITLEMENTS_CHANGED,
      aggregateType: 'billing_account',
      aggregateId: account.id,
      organizationId,
      actor: eventActorOf(actor),
      payload: { organizationId, version, lostFeatures: lost, gainedFeatures: gained },
    });
    return { result, version, lostFeatures: lost, gainedFeatures: gained };
  }
}
