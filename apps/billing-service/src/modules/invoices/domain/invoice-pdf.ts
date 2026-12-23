/**
 * Minimal dependency-free single-page PDF writer for invoices (BILLING §7). Text only (Helvetica,
 * WinAnsi): seller / buyer blocks, number, dates, line items and totals. Pure: same input → same bytes.
 */
export interface InvoicePdfParty {
  name: string;
  lines?: string[];
}

export interface InvoicePdfItem {
  description: string;
  quantity: number;
  unitAmountMinor: number;
  amountMinor: number;
}

export interface InvoicePdfInput {
  number: string;
  currency: string;
  seller: InvoicePdfParty;
  buyer: InvoicePdfParty;
  issuedAt?: Date | null;
  dueAt?: Date | null;
  items: InvoicePdfItem[];
  subtotalMinor: number;
  discountMinor: number;
  taxRateBps: number;
  taxMinor: number;
  totalMinor: number;
  amountPaidMinor: number;
  amountDueMinor: number;
}

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 50;
const LINE_H = 14;

/** Format minor units (2 decimals) with the currency code. */
export const formatMoney = (minor: number, currency: string): string => {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')} ${currency}`;
};

const day = (d?: Date | null) => (d ? d.toISOString().slice(0, 10) : '-');

/** Escape a string for a PDF literal string; non-Latin-1 characters become '?'. */
export function pdfText(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (ch === '\\' || ch === '(' || ch === ')') out += `\\${ch}`;
    else if (code < 32) out += ' ';
    else if (code > 255) out += '?';
    else if (code > 126) out += `\\${code.toString(8).padStart(3, '0')}`;
    else out += ch;
  }
  return out;
}

interface TextLine {
  text: string;
  size: number;
  x: number;
  bold?: boolean;
}

function layout(input: InvoicePdfInput): TextLine[] {
  const L: TextLine[] = [];
  const add = (text: string, size = 10, x = MARGIN, bold = false) => L.push({ text, size, x, bold });
  const gap = () => add('', 10);
  const cur = input.currency;
  add(`INVOICE ${input.number}`, 18, MARGIN, true);
  gap();
  add(`Issued: ${day(input.issuedAt)}`);
  add(`Due: ${day(input.dueAt)}`);
  gap();
  add('From', 10, MARGIN, true);
  add(input.seller.name);
  for (const l of input.seller.lines ?? []) add(l);
  gap();
  add('Bill to', 10, MARGIN, true);
  add(input.buyer.name);
  for (const l of input.buyer.lines ?? []) add(l);
  gap();
  add('Description', 10, MARGIN, true);
  for (const it of input.items) {
    const left = it.description.length > 60 ? `${it.description.slice(0, 57)}...` : it.description;
    add(`${left}  x${it.quantity} @ ${formatMoney(it.unitAmountMinor, cur)}  =  ${formatMoney(it.amountMinor, cur)}`);
  }
  gap();
  add(`Subtotal: ${formatMoney(input.subtotalMinor, cur)}`);
  if (input.discountMinor) add(`Discount: -${formatMoney(input.discountMinor, cur)}`);
  add(`Tax (${(input.taxRateBps / 100).toFixed(2)}%): ${formatMoney(input.taxMinor, cur)}`);
  add(`Total: ${formatMoney(input.totalMinor, cur)}`, 12, MARGIN, true);
  add(`Paid: ${formatMoney(input.amountPaidMinor, cur)}`);
  add(`Amount due: ${formatMoney(input.amountDueMinor, cur)}`, 12, MARGIN, true);
  return L;
}

/** Render a single-page PDF 1.4 document. Lines beyond the page are truncated. */
export function renderInvoicePdf(input: InvoicePdfInput): Buffer {
  const lines = layout(input);
  const maxLines = Math.floor((PAGE_H - 2 * MARGIN) / LINE_H);
  let y = PAGE_H - MARGIN;
  let content = '';
  for (const line of lines.slice(0, maxLines)) {
    if (line.text)
      content += `BT /${line.bold ? 'F2' : 'F1'} ${line.size} Tf ${line.x} ${y} Td (${pdfText(line.text)}) Tj ET\n`;
    y -= Math.max(LINE_H, line.size + 4);
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>`,
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
