/**
 * Saga step `billing.org-provisioning` (ADR-0015, ARCHITECTURE §7 "Org provisioning", BILLING §11),
 * consumer of `organization.created` on `events.billing`, executed by the worker inside `consumeOnce`
 * (inbox row + effect in ONE `billing` transaction). The effect is AccountProvisioningService's — the same
 * code as the `ensure` APIs and the provisioning-scan job. `ent:ver` is not published from inside the
 * consumer transaction; core picks the version up through its `entitlements.changed` mirror (and the
 * fallback snapshot it serves meanwhile is the default free plan).
 */
import { EVENT_TYPES, type IntegrationEvent } from '@nexuscore/contracts';
import { z } from 'zod';

import type { BillingEventHandler } from '../../../domain/billing-event-handler.js';
import { SYSTEM_ACTOR } from '../../shared/billing-actor.js';
import type { AccountProvisioningService } from '../application/account-provisioning.service.js';

export const ORG_PROVISIONING_CONSUMER = 'billing.org-provisioning';

const payloadSchema = z.object({
  organizationId: z.uuid(),
  name: z.string().min(1),
});

export class OrganizationProvisioningError extends Error {}

export function createOrgProvisioningHandler(provisioning: AccountProvisioningService): BillingEventHandler {
  return {
    consumer: ORG_PROVISIONING_CONSUMER,
    eventTypes: [EVENT_TYPES.ORGANIZATION_CREATED],
    async handle(event: IntegrationEvent, tx) {
      const payload = payloadSchema.parse(event.payload);
      // The tenant comes from the envelope written by core-api, and must agree with the payload (P14).
      if (event.organizationId !== payload.organizationId)
        throw new OrganizationProvisioningError(`event ${event.id}: organizationId mismatch`);
      await provisioning.provisionInTransaction(tx, payload.organizationId, payload.name, SYSTEM_ACTOR);
    },
  };
}
