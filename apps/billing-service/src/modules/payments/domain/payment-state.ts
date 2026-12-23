/**
 * Payment attempt lifecycle (BILLING §5.2): state only moves forward. SUCCEEDED may follow any non-final
 * state (money received after an expiry/failure must still be applied); refunded states are never overwritten.
 */
export type PaymentState =
  | 'PENDING'
  | 'REQUIRES_ACTION'
  | 'PROCESSING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

const ALLOWED: Record<PaymentState, readonly PaymentState[]> = {
  PENDING: ['REQUIRES_ACTION', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED'],
  REQUIRES_ACTION: ['PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED'],
  PROCESSING: ['SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED'],
  FAILED: ['SUCCEEDED'],
  CANCELLED: ['SUCCEEDED'],
  EXPIRED: ['SUCCEEDED'],
  SUCCEEDED: [],
  REFUNDED: [],
  PARTIALLY_REFUNDED: [],
};

export const canTransitionPayment = (from: PaymentState, to: PaymentState): boolean => ALLOWED[from].includes(to);

/** In-flight attempts (an invoice with one of these should not get a second attempt on the same provider). */
export const isOpenPayment = (s: PaymentState): boolean =>
  s === 'PENDING' || s === 'REQUIRES_ACTION' || s === 'PROCESSING';

export const toPaymentState = (providerStatus: string): PaymentState => providerStatus.toUpperCase() as PaymentState;
