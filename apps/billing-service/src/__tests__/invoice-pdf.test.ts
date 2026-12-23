import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  formatMoney,
  type InvoicePdfInput,
  pdfText,
  renderInvoicePdf,
} from '../modules/invoices/domain/invoice-pdf.js';
import { invoicePdfKey, LocalInvoicePdfStore } from '../modules/invoices/infrastructure/invoice-pdf-store.js';

const input: InvoicePdfInput = {
  number: 'INV-2026-000123',
  currency: 'USD',
  seller: { name: 'NexusCore', lines: ['1 Main St'] },
  buyer: { name: 'Acme (Pty) Ltd', lines: ['Addis Ababa'] },
  issuedAt: new Date('2026-12-01T00:00:00Z'),
  dueAt: new Date('2026-12-15T00:00:00Z'),
  items: [{ description: 'Pro plan', quantity: 1, unitAmountMinor: 10_000, amountMinor: 10_000 }],
  subtotalMinor: 10_000,
  discountMinor: 0,
  taxRateBps: 1500,
  taxMinor: 1_500,
  totalMinor: 11_500,
  amountPaidMinor: 0,
  amountDueMinor: 11_500,
};

describe('renderInvoicePdf', () => {
  it('produces a structurally valid PDF containing the invoice data', () => {
    const text = renderInvoicePdf(input).toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain('INVOICE INV-2026-000123');
    expect(text).toContain('Acme \\(Pty\\) Ltd');
    expect(text).toContain('115.00 USD');
    const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(xref, xref + 4)).toBe('xref');
  });

  it('is deterministic and escapes text', () => {
    expect(renderInvoicePdf(input).equals(renderInvoicePdf(input))).toBe(true);
    expect(pdfText('a(b)\\c€')).toBe('a\\(b\\)\\\\c?');
    expect(formatMoney(-5, 'ETB')).toBe('-0.05 ETB');
  });
});

describe('LocalInvoicePdfStore', () => {
  it('overwrites the same key and rejects traversal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'inv-'));
    const store = new LocalInvoicePdfStore(dir);
    const key = invoicePdfKey('org', 'inv');
    await store.put(key, Buffer.from('one'));
    await store.put(key, Buffer.from('two'));
    expect((await readFile(join(dir, key))).toString()).toBe('two');
    await expect(store.put('../x.pdf', Buffer.from('x'))).rejects.toThrow(/invalid/);
  });
});
