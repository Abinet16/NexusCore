/** Billing profile (API-CONTRACTS §6.9): legal name / email / address / tax id of the billing account. `taxExempt` is platform-managed. */
import { Inject, Injectable } from '@nestjs/common';
import type { BillingProfileInput, BillingProfileView } from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';
import type { BillingAccount } from '@nexuscore/db-billing';

import { BILLING_DB, type BillingDbClient, BillingTransactionHost } from '../../../domain/tokens.js';
import { type BillingActor, requestAudit } from '../../shared/billing-actor.js';

const FIELDS = [
  'legalName',
  'addressLine1',
  'addressLine2',
  'city',
  'region',
  'postalCode',
  'country',
  'taxId',
] as const;

export const toBillingProfile = (a: BillingAccount): BillingProfileView => ({
  legalName: a.legalName,
  email: a.billingEmail,
  addressLine1: a.addressLine1,
  addressLine2: a.addressLine2,
  city: a.city,
  region: a.region,
  postalCode: a.postalCode,
  country: a.country,
  taxId: a.taxId,
  taxExempt: a.taxExempt,
});

@Injectable()
export class BillingProfileService {
  constructor(
    @Inject(BILLING_DB) private readonly db: BillingDbClient,
    private readonly tx: BillingTransactionHost,
  ) {}

  async get(organizationId: string): Promise<BillingProfileView> {
    const account = await this.db.billingAccount.findUnique({ where: { organizationId } });
    if (!account) throw new AppException('NOT_FOUND', 'Billing account not found.');
    return toBillingProfile(account);
  }

  async update(organizationId: string, input: BillingProfileInput, actor: BillingActor): Promise<BillingProfileView> {
    return this.tx.run(async (tx) => {
      const before = await tx.billingAccount.findUnique({ where: { organizationId } });
      if (!before) throw new AppException('NOT_FOUND', 'Billing account not found.');
      const data: Record<string, string | null> = {};
      for (const f of FIELDS) if (input[f] !== undefined) data[f] = input[f] ?? null;
      if (input.email !== undefined) data.billingEmail = input.email;
      const changed = Object.keys(data).filter((k) => (before as unknown as Record<string, unknown>)[k] !== data[k]);
      if (changed.length === 0) return toBillingProfile(before);
      const after = await tx.billingAccount.update({ where: { organizationId }, data });
      // Field names only: values (tax id, address) are not copied into the audit log.
      await requestAudit(tx, {
        organizationId,
        actor,
        action: 'billing_profile.updated',
        resourceType: 'billing_account',
        resourceId: after.id,
        metadata: { fields: changed.map((k) => (k === 'billingEmail' ? 'email' : k)) },
      });
      return toBillingProfile(after);
    });
  }
}
