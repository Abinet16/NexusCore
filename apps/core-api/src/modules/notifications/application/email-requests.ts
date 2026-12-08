/**
 * Email producer side (P3-2): enqueue a transactional email by writing a `notification.email_requested`
 * outbox event — in the caller's transaction when there is one, so the email exists iff the state
 * change committed. The worker relays it to `events.notifications` (consumer `notification.deliver-email`).
 */
import { type EmailRequest, type EmailTemplateKey, EVENT_TYPES } from '@nexuscore/contracts';
import { type OutboxTransaction, writeOutboxEvent } from '@nexuscore/service-kit';

export interface EnqueueEmailOptions {
  /** Aggregate the email belongs to (e.g. `user`/<id>, `invitation`/<id>) — for ops queries only. */
  aggregate?: { type: string; id: string };
  organizationId?: string | null;
}

export async function enqueueEmail<K extends EmailTemplateKey>(
  db: OutboxTransaction,
  request: EmailRequest<K>,
  options: EnqueueEmailOptions = {},
): Promise<string> {
  const event = await writeOutboxEvent(db, {
    source: 'core-api',
    type: EVENT_TYPES.NOTIFICATION_EMAIL_REQUESTED,
    aggregateType: options.aggregate?.type ?? 'email',
    aggregateId: options.aggregate?.id ?? request.to,
    organizationId: options.organizationId ?? null,
    payload: { ...request, to: request.to.toLowerCase() },
  });
  return event.id;
}
