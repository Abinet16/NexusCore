/**
 * Saved payment methods (API-CONTRACTS §6.10). Only tokenised references live here (brand / last4 / expiry),
 * never a PAN. Adding a method goes through the provider's hosted setup (`createPaymentMethodSetup`);
 * completion arrives by webhook (`payment_method.attached`) and is applied by `applyWebhook`.
 */
import { Inject, Injectable } from '@nestjs/common';
import {
  BILLING_RULES,
  type PaymentMethodSetupResponse,
  type PaymentMethodView,
  type PaymentProviderKey,
} from '@nexuscore/contracts';
import { AppException, InjectConfig } from '@nexuscore/service-kit';
import type { PaymentMethod } from '@nexuscore/db-billing';

import type { BillingServiceConfig } from '../../../config/billing-service.config.js';
import { createTenantClient } from '../../../database/tenant-client.js';
import { BILLING_DB, type BillingDbClient, BillingTransactionHost } from '../../../domain/tokens.js';
import { type BillingActor, requestAudit, SYSTEM_ACTOR } from '../../shared/billing-actor.js';
import { PaymentProviderRegistry } from '../domain/provider-registry.js';
import { PAYMENT_PROVIDER_REGISTRY } from '../payments.tokens.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new AppException('NOT_FOUND', 'Payment method not found.');

export const toPaymentMethodView = (m: PaymentMethod): PaymentMethodView => ({
  id: m.id,
  provider: m.provider.toLowerCase() as PaymentProviderKey,
  type: m.type.toLowerCase() as PaymentMethodView['type'],
  brand: m.brand,
  last4: m.last4,
  expMonth: m.expMonth,
  expYear: m.expYear,
  isDefault: m.isDefault,
  status: m.status.toLowerCase() as PaymentMethodView['status'],
  createdAt: m.createdAt.toISOString(),
});

/** Provider-agnostic payload of `payment_method.attached` / `.detached` (set by the provider adapter). */
export interface WebhookPaymentMethod {
  providerCustomerId?: string;
  paymentMethod?: {
    id?: string;
    type?: string;
    brand?: string | null;
    last4?: string | null;
    expMonth?: number | null;
    expYear?: number | null;
  };
}

@Injectable()
export class PaymentMethodsService {
  constructor(
    @Inject(BILLING_DB) private readonly db: BillingDbClient,
    private readonly tx: BillingTransactionHost,
    @Inject(PAYMENT_PROVIDER_REGISTRY) private readonly registry: PaymentProviderRegistry,
    @InjectConfig() private readonly config: BillingServiceConfig,
  ) {}

  private scoped(organizationId: string) {
    return createTenantClient(this.db as never as Parameters<typeof createTenantClient>[0], organizationId);
  }

  async list(organizationId: string): Promise<PaymentMethodView[]> {
    const rows = await this.scoped(organizationId).paymentMethod.findMany({
      where: { status: { not: 'DETACHED' } },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return rows.map(toPaymentMethodView);
  }

  /** Starts the provider's hosted setup; the method appears in `list` once the provider's webhook arrives. */
  async setup(
    organizationId: string,
    providerKey: PaymentProviderKey,
    ctx: { userEmail: string; idempotencyKey: string },
  ): Promise<PaymentMethodSetupResponse> {
    const provider = this.registry.get(providerKey);
    if (!provider?.createPaymentMethodSetup || !provider.ensureCustomer) {
      throw new AppException('BUSINESS_RULE_VIOLATION', `${providerKey} does not support saved payment methods.`, {
        meta: { rule: BILLING_RULES.PROVIDER_NOT_SUPPORTED, provider: providerKey },
      });
    }
    const dbProvider = providerKey.toUpperCase() as 'STRIPE';
    const account = await this.db.billingAccount.findUnique({ where: { organizationId } });
    if (!account) throw new AppException('NOT_FOUND', 'Billing account not found.');
    let customer = await this.db.billingCustomer.findFirst({ where: { organizationId, provider: dbProvider } });
    if (!customer) {
      const created = await provider.ensureCustomer({
        organizationId,
        email: account.billingEmail ?? ctx.userEmail,
        ...(account.legalName ? { name: account.legalName } : {}),
      });
      await this.db.billingCustomer.createMany({
        data: [{ organizationId, provider: dbProvider, providerCustomerId: created.providerCustomerId }],
        skipDuplicates: true,
      });
      customer = await this.db.billingCustomer.findFirst({ where: { organizationId, provider: dbProvider } });
    }
    const appUrl = this.config.APP_URL.replace(/\/$/, '');
    const result = await provider.createPaymentMethodSetup({
      organizationId,
      providerCustomerId: customer!.providerCustomerId,
      successUrl: `${appUrl}/settings/billing?setup=success`,
      cancelUrl: `${appUrl}/settings/billing?setup=cancelled`,
      idempotencyKey: `${organizationId}:${ctx.idempotencyKey}`,
    });
    return {
      ...(result.setupUrl ? { setupUrl: result.setupUrl } : {}),
      ...(result.clientSecret ? { clientSecret: result.clientSecret } : {}),
    };
  }

  async setDefault(organizationId: string, id: string, actor: BillingActor): Promise<PaymentMethodView> {
    return this.tx.run(async (tx) => {
      const scoped = createTenantClient(tx, organizationId);
      const method = UUID.test(id) ? await scoped.paymentMethod.findFirst({ where: { id, status: 'ACTIVE' } }) : null;
      if (!method) throw notFound();
      if (!method.isDefault) {
        // The partial unique index allows one default per org: clear first, then set.
        await scoped.paymentMethod.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
        await scoped.paymentMethod.updateMany({ where: { id }, data: { isDefault: true } });
        await requestAudit(tx, {
          organizationId,
          actor,
          action: 'payment_method.default_set',
          resourceType: 'payment_method',
          resourceId: id,
          metadata: { provider: method.provider.toLowerCase() },
        });
      }
      return toPaymentMethodView((await scoped.paymentMethod.findFirst({ where: { id } }))!);
    });
  }

  async remove(organizationId: string, id: string, actor: BillingActor): Promise<void> {
    const method = UUID.test(id)
      ? await this.scoped(organizationId).paymentMethod.findFirst({ where: { id, status: { not: 'DETACHED' } } })
      : null;
    if (!method) throw notFound();
    const provider = this.registry.get(method.provider.toLowerCase() as PaymentProviderKey);
    if (provider?.detachPaymentMethod) {
      try {
        await provider.detachPaymentMethod({ providerPaymentMethodId: method.providerPaymentMethodId });
      } catch (err) {
        throw new AppException('PAYMENT_PROVIDER_ERROR', 'The payment provider could not remove the payment method.', {
          cause: err,
        });
      }
    }
    await this.tx.run((tx) => this.markDetached(tx, organizationId, method, actor));
  }

  private async markDetached(
    tx: Parameters<Parameters<BillingTransactionHost['run']>[0]>[0],
    organizationId: string,
    method: PaymentMethod,
    actor: BillingActor,
  ) {
    const scoped = createTenantClient(tx, organizationId);
    await scoped.paymentMethod.updateMany({ where: { id: method.id }, data: { status: 'DETACHED', isDefault: false } });
    if (method.isDefault) {
      const next = await scoped.paymentMethod.findFirst({ where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' } });
      if (next) await scoped.paymentMethod.updateMany({ where: { id: next.id }, data: { isDefault: true } });
    }
    await requestAudit(tx, {
      organizationId,
      actor,
      action: 'payment_method.removed',
      resourceType: 'payment_method',
      resourceId: method.id,
      metadata: { provider: method.provider.toLowerCase() },
    });
  }

  /**
   * Webhook completion of a setup (`payment_method.attached`) or provider-side removal (`payment_method.detached`).
   * The tenant is derived from the provider customer we created (never from the payload's claims). Idempotent.
   * Returns false when the event does not belong to a known customer / method (ignored).
   */
  async applyWebhook(
    provider: PaymentProviderKey,
    type: 'attached' | 'detached',
    data: WebhookPaymentMethod,
  ): Promise<boolean> {
    const pm = data.paymentMethod;
    if (!pm?.id) return false;
    const dbProvider = provider.toUpperCase() as 'STRIPE';
    if (type === 'detached') {
      const method = await this.db.paymentMethod.findFirst({
        where: { provider: dbProvider, providerPaymentMethodId: pm.id, status: { not: 'DETACHED' } },
      });
      if (!method) return false;
      await this.tx.run((tx) => this.markDetached(tx, method.organizationId, method, SYSTEM_ACTOR));
      return true;
    }
    if (!data.providerCustomerId) return false;
    const customer = await this.db.billingCustomer.findFirst({
      where: { provider: dbProvider, providerCustomerId: data.providerCustomerId },
    });
    if (!customer) return false;
    const organizationId = customer.organizationId;
    await this.tx.run(async (tx) => {
      const scoped = createTenantClient(tx, organizationId);
      const existing = await tx.paymentMethod.findUnique({
        where: { provider_providerPaymentMethodId: { provider: dbProvider, providerPaymentMethodId: pm.id! } },
      });
      if (existing && existing.organizationId !== organizationId) return; // never move a method across tenants
      const hasDefault = (await scoped.paymentMethod.count({ where: { status: 'ACTIVE', isDefault: true } })) > 0;
      const fields = {
        type: (pm.type === 'card' ? 'CARD' : 'OTHER') as 'CARD',
        brand: pm.brand ?? null,
        last4: pm.last4 ? pm.last4.slice(-4) : null,
        expMonth: pm.expMonth ?? null,
        expYear: pm.expYear ?? null,
        status: 'ACTIVE' as const,
      };
      let id: string;
      if (existing) {
        await tx.paymentMethod.update({ where: { id: existing.id }, data: fields });
        id = existing.id;
      } else {
        id = (
          await tx.paymentMethod.create({
            data: {
              organizationId,
              provider: dbProvider,
              providerPaymentMethodId: pm.id!,
              ...fields,
              isDefault: !hasDefault,
            },
          })
        ).id;
      }
      await requestAudit(tx, {
        organizationId,
        actor: SYSTEM_ACTOR,
        action: 'payment_method.added',
        resourceType: 'payment_method',
        resourceId: id,
        metadata: { provider, brand: fields.brand, last4: fields.last4 },
      });
    });
    return true;
  }
}
