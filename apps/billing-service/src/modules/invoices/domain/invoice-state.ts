/** Invoice lifecycle (BILLING §7): DRAFT → OPEN (finalise) → VOID; items/amounts are immutable once OPEN. */
export type InvoiceState = 'DRAFT' | 'OPEN' | 'PAID' | 'VOID' | 'UNCOLLECTIBLE';

export const canFinalize = (status: InvoiceState): boolean => status === 'DRAFT';
/** Void: OPEN with nothing paid (payments of a voided invoice are refunded by admin, not by this module). */
export const canVoid = (status: InvoiceState, amountPaidMinor: number): boolean =>
  status === 'OPEN' && amountPaidMinor === 0;
