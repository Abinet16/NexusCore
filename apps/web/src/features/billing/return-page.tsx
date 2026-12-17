'use client';

import { Alert, Button, Card, Spin } from 'antd';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { workspacePath } from '../session/post-login';
import { useWorkspace } from '../workspace/workspace-context';
import { useInvoice, useSubscription } from './api';
import { takePendingInvoice } from './redirect';

export const RETURN_POLL_INTERVAL_MS = 2000;
export const RETURN_POLL_MAX_ATTEMPTS = 15;

/**
 * Landing page after hosted checkout. `status=success` polls the invoice (when known) or the subscription for a
 * bounded time — the provider webhook, not this redirect, settles payment — then shows "still processing".
 */
export function BillingReturn({
  status,
  invoiceId: invoiceIdParam,
}: {
  status: string | undefined;
  invoiceId?: string | undefined;
}) {
  // change-plan checkouts carry no invoiceId in the URL; read the one remembered before redirecting (client only)
  const [pendingInvoiceId, setPendingInvoiceId] = useState<string | undefined>(undefined);
  const [pendingChecked, setPendingChecked] = useState(invoiceIdParam !== undefined);
  useEffect(() => {
    if (invoiceIdParam !== undefined) return;
    setPendingInvoiceId(takePendingInvoice());
    setPendingChecked(true);
  }, [invoiceIdParam]);
  const invoiceId = invoiceIdParam ?? pendingInvoiceId;
  const { organization } = useWorkspace();
  const back = `${workspacePath(organization.slug)}/billing`;
  const success = status === 'success';
  const [attempts, setAttempts] = useState(0);
  const polling = success && pendingChecked && attempts < RETURN_POLL_MAX_ATTEMPTS;
  const interval = polling ? RETURN_POLL_INTERVAL_MS : false;

  const subscription = useSubscription(organization.id);
  const invoice = useInvoice(organization.id, invoiceId ?? '', invoiceId ? interval : false);
  // the subscription query has no interval of its own: refetch it on each tick
  const refetchSubscription = subscription.refetch;
  useEffect(() => {
    if (!polling) return;
    const t = setTimeout(() => {
      setAttempts((n) => n + 1);
      if (!invoiceId) void refetchSubscription();
    }, RETURN_POLL_INTERVAL_MS);
    return () => clearTimeout(t);
  }, [polling, attempts, invoiceId, refetchSubscription]);

  const paid = !pendingChecked
    ? false
    : invoiceId
      ? invoice.data?.status === 'paid'
      : subscription.data?.status === 'active';

  let body;
  if (!success) {
    body = (
      <Alert
        type="warning"
        showIcon
        title="Payment cancelled"
        description="No payment was taken. You can retry from the billing page."
      />
    );
  } else if (paid) {
    body = (
      <Alert type="success" showIcon title="Payment received" description="Thank you. Your billing is up to date." />
    );
  } else if (polling) {
    body = (
      <div className="flex items-center gap-3" data-testid="return-processing">
        <Spin /> <span>Confirming your payment…</span>
      </div>
    );
  } else {
    body = (
      <Alert
        type="info"
        showIcon
        title="Still processing"
        description="Your payment is taking longer than usual to confirm. It will appear on the billing page shortly."
      />
    );
  }

  return (
    <section className="flex max-w-xl flex-col gap-4">
      <h1 className="text-2xl font-semibold">Payment</h1>
      <Card>{body}</Card>
      <Link href={back}>
        <Button>Back to billing</Button>
      </Link>
    </section>
  );
}
