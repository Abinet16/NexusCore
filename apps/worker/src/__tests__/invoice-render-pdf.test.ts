import { type IntegrationEvent } from '@nexuscore/contracts';
import { createInvoicePdfHandler, type InvoicePdfStore } from '@nexuscore/billing-service/domain';

const ORG = '0190c0de-0000-7000-8000-000000000001';
const INV = '0190c0de-0000-7000-8000-000000000002';

const event = (organizationId: string | null = ORG): IntegrationEvent => ({
  id: '0190c0de-0000-7000-8000-00000000000a',
  type: 'invoice.finalized',
  version: 1,
  source: 'billing-service',
  organizationId,
  occurredAt: new Date().toISOString(),
  traceparent: null,
  actor: { type: 'system' },
  payload: { invoiceId: INV },
});

const row = {
  number: 'INV-2026-000007',
  currency: 'USD',
  issuedAt: new Date('2026-12-01'),
  dueAt: null,
  billingDetails: { legalName: 'Acme' },
  items: [{ description: 'Pro', quantity: 1, unitAmountMinor: 100n, amountMinor: 100n }],
  subtotalMinor: 100n,
  discountMinor: 0n,
  taxRateBps: 0,
  taxMinor: 0n,
  totalMinor: 100n,
  amountPaidMinor: 0n,
  amountDueMinor: 100n,
};

// tenant client = tx extended; the mock tx exposes `invoice.findFirst` and a no-op `$extends`/`$executeRaw`.
function fakeTx(found: unknown) {
  const findFirst = jest.fn().mockResolvedValue(found);
  const tx: Record<string, unknown> = { invoice: { findFirst }, $executeRaw: jest.fn() };
  tx.$extends = () => tx;
  return { tx, findFirst };
}

describe('invoice.render-pdf handler', () => {
  it('renders and stores the PDF under a deterministic key (re-run overwrites)', async () => {
    const put = jest.fn().mockResolvedValue(undefined);
    const store: InvoicePdfStore = { put };
    const handler = createInvoicePdfHandler(store);
    const { tx } = fakeTx(row);
    await handler.handle(event(), tx as never);
    await handler.handle(event(), tx as never);
    expect(put).toHaveBeenCalledTimes(2);
    const [key, bytes] = put.mock.calls[0] as [string, Buffer];
    expect(key).toBe(`invoices/${ORG}/${INV}.pdf`);
    expect(bytes.toString('latin1')).toContain('INV-2026-000007');
    expect(handler.eventTypes).toEqual(['invoice.finalized']);
  });

  it('does nothing when the invoice is missing, and rejects tenantless events', async () => {
    const put = jest.fn();
    const handler = createInvoicePdfHandler({ put });
    await handler.handle(event(), fakeTx(null).tx as never);
    expect(put).not.toHaveBeenCalled();
    await expect(handler.handle(event(null), fakeTx(row).tx as never)).rejects.toThrow(/organizationId/);
  });
});
