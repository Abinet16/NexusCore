/** Invoice numbering (BILLING §7): one sequence row per calendar year `INV-<YYYY>`, number `INV-2026-000123`. */
export const invoiceSequenceId = (year: number): string => `INV-${year}`;

export const formatInvoiceNumber = (year: number, value: number): string => {
  if (!Number.isInteger(value) || value < 1) throw new RangeError('sequence value must be a positive integer.');
  return `${invoiceSequenceId(year)}-${String(value).padStart(6, '0')}`;
};
