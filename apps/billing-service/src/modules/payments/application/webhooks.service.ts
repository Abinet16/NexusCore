/**
 * Webhook ingestion + processing (BILLING §5.2). Verify the signature on the raw body (invalid → 400, nothing
 * stored), insert with unique (provider, event id) (duplicate → 200 without reprocessing), then process:
 * claim → resolve our payment by (provider, reference) → `verifyPayment` → `PaymentsService.applyResult`.
 * Processing runs inline right after the durable insert; failures are recorded (attempts / last_error) and can
 * be replayed by a platform admin.
 */
import { Inject, Injectable } from '@nestjs/common';
import { type PaymentProviderKey, type NormalizedWebhookEvent } from '@nexuscore/contracts';
import { AppException, LOGGER } from '@nexuscore/service-kit';
import { createCounter, type Logger } from '@nexuscore/observability';

import { BillingTransactionHost } from '../../../domain/tokens.js';
import { type BillingActor, requestAudit, SYSTEM_ACTOR } from '../../shared/billing-actor.js';
import { InvalidWebhookSignatureError } from '../domain/webhook-errors.js';
import { PaymentProviderRegistry } from '../domain/provider-registry.js';
import { type WebhookEventRow, WebhooksRepository } from '../infrastructure/webhooks.repository.js';
import { PAYMENT_PROVIDER_REGISTRY } from '../payments.tokens.js';
import { PaymentMethodsService, type WebhookPaymentMethod } from './payment-methods.service.js';
import { PaymentsService } from './payments.service.js';

/** `nexuscore_billing_webhook_events_total{provider,outcome}`; outcome = rejected | duplicate | processed | ignored | failed. */
const webhookEvents = createCounter(
  'nexuscore.billing.webhook.events',
  'Payment webhook deliveries by outcome',
  '{event}',
);

const PAYMENT_EVENTS = new Set(['payment.succeeded', 'payment.failed', 'payment.pending', 'checkout.expired']);

export interface WebhookEventView {
  id: string;
  provider: PaymentProviderKey;
  providerEventId: string;
  type: string;
  status: string;
  attempts: number;
  lastError: string | null;
  paymentId: string | null;
  receivedAt: string;
  processedAt: string | null;
}

export const toWebhookEventView = (e: WebhookEventRow): WebhookEventView => ({
  id: e.id,
  provider: e.provider.toLowerCase() as PaymentProviderKey,
  providerEventId: e.providerEventId,
  type: e.eventType,
  status: e.status.toLowerCase(),
  attempts: e.attempts,
  lastError: e.lastError,
  paymentId: e.paymentId,
  receivedAt: e.receivedAt.toISOString(),
  processedAt: e.processedAt?.toISOString() ?? null,
});

@Injectable()
export class WebhooksService {
  constructor(
    private readonly repo: WebhooksRepository,
    private readonly payments: PaymentsService,
    private readonly methods: PaymentMethodsService,
    private readonly tx: BillingTransactionHost,
    @Inject(PAYMENT_PROVIDER_REGISTRY) private readonly registry: PaymentProviderRegistry,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Returns after the durable insert (and an inline processing attempt for first deliveries). */
  async ingest(
    providerKey: string,
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<{ received: true }> {
    const provider = this.registry.get(providerKey.toLowerCase() as PaymentProviderKey);
    if (!provider) throw new AppException('NOT_FOUND', 'Unknown payment provider.');
    let event: NormalizedWebhookEvent;
    try {
      event = await provider.verifyWebhook({ rawBody, headers });
    } catch (err) {
      webhookEvents.add(1, {
        provider: provider.key,
        outcome: err instanceof InvalidWebhookSignatureError ? 'rejected' : 'failed',
      });
      this.logger.warn(
        { provider: provider.key, err: err instanceof Error ? err.message : String(err) },
        'webhook signature rejected',
      );
      if (err instanceof InvalidWebhookSignatureError)
        throw new AppException('BAD_REQUEST', 'Invalid webhook signature.');
      throw err;
    }
    const dbProvider = provider.key.toUpperCase() as 'STRIPE';
    const fresh = await this.repo.insertIfNew({
      provider: dbProvider,
      providerEventId: event.providerEventId,
      eventType: event.type,
      signatureValid: true,
      payload: {
        type: event.type,
        providerReference: event.providerReference ?? null,
        paymentId: event.paymentId ?? null,
        organizationId: event.organizationId ?? null,
        occurredAt: event.occurredAt.toISOString(),
        data: event.payload,
      } as never,
    });
    if (!fresh) {
      webhookEvents.add(1, { provider: provider.key, outcome: 'duplicate' });
      return { received: true }; // duplicate delivery
    }
    const row = await this.repo.findByKey(dbProvider, event.providerEventId);
    if (row) await this.process(row.id);
    return { received: true };
  }

  /** Claim-and-apply; never throws (failures are recorded on the row). */
  async process(id: string, actor: BillingActor = SYSTEM_ACTOR): Promise<void> {
    if (!(await this.repo.claim(id))) return; // already handled / in flight
    const event = (await this.repo.find(id))!;
    try {
      const payload = event.payload as {
        providerReference?: string | null;
        paymentId?: string | null;
        organizationId?: string | null;
      };
      const provider = this.registry.get(event.provider.toLowerCase() as PaymentProviderKey);
      if (event.eventType === 'payment_method.attached' || event.eventType === 'payment_method.detached') {
        const data = (event.payload as { data?: WebhookPaymentMethod }).data ?? {};
        const applied = await this.methods.applyWebhook(
          event.provider.toLowerCase() as PaymentProviderKey,
          event.eventType === 'payment_method.attached' ? 'attached' : 'detached',
          data,
        );
        webhookEvents.add(1, { provider: event.provider.toLowerCase(), outcome: applied ? 'processed' : 'ignored' });
        await this.repo.finish(id, {
          status: applied ? 'PROCESSED' : 'IGNORED',
          processedAt: new Date(),
          lastError: null,
        });
        return;
      }
      let payment = null;
      if (PAYMENT_EVENTS.has(event.eventType)) {
        if (payload.providerReference)
          payment = await this.repo.paymentByReference(event.provider, payload.providerReference);
        // No stored reference (e.g. Stripe payment_intent.*): look up by our id; the org must match (tenant safety).
        else if (
          payload.paymentId &&
          payload.organizationId &&
          UUID.test(payload.paymentId) &&
          UUID.test(payload.organizationId)
        ) {
          payment = await this.repo.paymentById(event.provider, payload.paymentId, payload.organizationId);
        }
      }
      const ref = payment?.providerReference ?? undefined;
      if (!payment || !provider || !ref) {
        webhookEvents.add(1, { provider: event.provider.toLowerCase(), outcome: 'ignored' });
        await this.repo.finish(id, { status: 'IGNORED', processedAt: new Date(), lastError: null });
        return;
      }
      const result = await provider.verifyPayment({ paymentId: payment.id, providerReference: ref });
      await this.payments.applyResult(payment.organizationId, payment.id, result, actor);
      webhookEvents.add(1, { provider: event.provider.toLowerCase(), outcome: 'processed' });
      await this.repo.finish(id, {
        status: 'PROCESSED',
        processedAt: new Date(),
        lastError: null,
        paymentId: payment.id,
        organizationId: payment.organizationId,
      });
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      webhookEvents.add(1, { provider: event.provider.toLowerCase(), outcome: 'failed' });
      this.logger.error({ webhookEventId: id, attempts: event.attempts, err: message }, 'webhook processing failed');
      await this.repo.finish(id, { status: 'FAILED', lastError: message });
    }
  }

  async listFailed(q: { limit: number; cursor?: string | undefined; status?: string | undefined }) {
    const after = q.cursor ? decodeCursor(q.cursor) : undefined;
    const status = (q.status ?? 'failed').toUpperCase() as 'FAILED';
    const rows = await this.repo.list({ status }, q.limit + 1, after);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    const nextCursor = rows.length > q.limit && last ? encodeCursor(last.receivedAt, last.id) : null;
    return { items: page.map(toWebhookEventView), nextCursor };
  }

  async retry(id: string, actor: BillingActor): Promise<WebhookEventView> {
    const event = UUID.test(id) ? await this.repo.find(id) : null;
    if (!event) throw new AppException('NOT_FOUND', 'Webhook event not found.');
    if (event.status !== 'FAILED') {
      throw new AppException(
        'INVALID_STATE_TRANSITION',
        `Webhook event is ${event.status.toLowerCase()} and cannot be retried.`,
        {
          meta: { from: event.status.toLowerCase(), to: 'processing' },
        },
      );
    }
    await this.tx.run((tx) =>
      requestAudit(tx, {
        organizationId: event.organizationId,
        actor,
        action: 'webhook_event.retried',
        resourceType: 'webhook_event',
        resourceId: id,
        metadata: {
          provider: event.provider.toLowerCase(),
          providerEventId: event.providerEventId,
          attempts: event.attempts,
        },
      }),
    );
    await this.process(id, actor);
    return toWebhookEventView((await this.repo.find(id))!);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const encodeCursor = (receivedAt: Date, id: string) =>
  Buffer.from(JSON.stringify({ t: receivedAt.toISOString(), id })).toString('base64url');
function decodeCursor(cursor: string): { receivedAt: Date; id: string } {
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { t: string; id: string };
    const receivedAt = new Date(v.t);
    if (Number.isNaN(receivedAt.getTime()) || !UUID.test(v.id)) throw new Error('bad');
    return { receivedAt, id: v.id };
  } catch {
    throw new AppException('VALIDATION_FAILED', 'Invalid cursor.');
  }
}
