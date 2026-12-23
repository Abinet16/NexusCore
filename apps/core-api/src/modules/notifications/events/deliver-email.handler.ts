/**
 * Core-domain consumer `notification.deliver-email` (P3-2), run by the worker on `events.notifications`
 * inside `consumeOnce` (inbox row + effect in one `core` transaction):
 *   1. validate the envelope payload, render the template,
 *   2. send through the Mailer port (SMTP) — a failure throws → rollback → BullMQ retry with backoff,
 *   3. scrub `payload.data` (one-time links) from the producing outbox row.
 * A redelivered event is skipped by the inbox, so a delivered email is not sent twice (a crash between
 * SMTP accept and commit can still duplicate — at-least-once, documented).
 */
import {
  DELIVER_EMAIL_CONSUMER,
  EMAIL_TEMPLATES,
  EVENT_TYPES,
  type IntegrationEvent,
  SCRUBBED_EMAIL_DATA,
} from '@nexuscore/contracts';
import type { Prisma } from '@nexuscore/db-core';
import { z } from 'zod';

import type { CoreEventHandler } from '../../../domain/core-event-handler.js';
import { renderEmail } from '../domain/email-templates.js';
import type { Mailer } from '../domain/mailer.js';

const emailRequestSchema = z.object({
  to: z.email().max(320),
  template: z.enum(Object.values(EMAIL_TEMPLATES) as [string, ...string[]]),
  data: z.record(z.string(), z.unknown()),
  locale: z.string().optional(),
  deliveryId: z.uuid().optional(),
});

/** Never retryable: the payload can not be fixed by retrying. */
export class InvalidEmailRequestError extends Error {}

/**
 * `db`: a client outside the consumer transaction, used to record a failed attempt on the notification
 * delivery row (the transaction itself rolls back on failure so BullMQ retries).
 */
export function createDeliverEmailHandler(
  mailer: Mailer,
  db?: { notificationDelivery: Pick<Prisma.TransactionClient['notificationDelivery'], 'updateMany'> },
): CoreEventHandler {
  return {
    consumer: DELIVER_EMAIL_CONSUMER,
    eventTypes: [EVENT_TYPES.NOTIFICATION_EMAIL_REQUESTED],
    transactionTimeoutMs: 30_000,
    async handle(event: IntegrationEvent, tx) {
      const parsed = emailRequestSchema.safeParse(event.payload);
      if (!parsed.success) throw new InvalidEmailRequestError(`event ${event.id}: invalid email request payload`);
      const request = parsed.data;
      try {
        const rendered = renderEmail(request.template as never, request.data as never);
        await mailer.send({ to: request.to, ...rendered });
      } catch (error) {
        if (request.deliveryId && db) {
          await db.notificationDelivery
            .updateMany({
              where: { id: request.deliveryId, status: { not: 'SENT' } },
              data: {
                status: 'FAILED',
                attempts: { increment: 1 },
                lastError: (error instanceof Error ? error.message : String(error)).slice(0, 1000),
              },
            })
            .catch(() => undefined);
        }
        throw error;
      }
      if (request.deliveryId) {
        await tx.notificationDelivery.updateMany({
          where: { id: request.deliveryId },
          data: { status: 'SENT', attempts: { increment: 1 }, lastError: null, sentAt: new Date() },
        });
      }
      await tx.$executeRaw`
        UPDATE outbox_events
        SET payload = jsonb_set(payload, '{payload,data}', to_jsonb(${SCRUBBED_EMAIL_DATA}::text))
        WHERE id = ${event.id}::uuid`;
    },
  };
}
