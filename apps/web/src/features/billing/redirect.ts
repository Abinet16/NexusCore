/** Full-page navigation to a hosted payment page (isolated so tests can mock it). */
export function redirectTo(url: string): void {
  window.location.assign(url);
}

/** Absolute return URL for hosted checkout (`/o/:slug/billing/return?status=…`). */
export function returnUrl(orgSlug: string, status: 'success' | 'cancel', invoiceId?: string): string {
  const q = new URLSearchParams({ status, ...(invoiceId ? { invoiceId } : {}) });
  return `${window.location.origin}/o/${encodeURIComponent(orgSlug)}/billing/return?${q.toString()}`;
}

const PENDING_INVOICE_KEY = 'nexuscore.billing.pendingInvoice';

/**
 * Change-plan only learns its invoice id from the response, after the return URL was sent, so the id is kept for
 * the return page here. Storage may be unavailable (private mode); the return page then falls back to the subscription.
 */
export function rememberPendingInvoice(invoiceId: string): void {
  try {
    window.sessionStorage.setItem(PENDING_INVOICE_KEY, invoiceId);
  } catch {
    // ignore: best effort
  }
}

export function takePendingInvoice(): string | undefined {
  try {
    const id = window.sessionStorage.getItem(PENDING_INVOICE_KEY) ?? undefined;
    window.sessionStorage.removeItem(PENDING_INVOICE_KEY);
    return id;
  } catch {
    return undefined;
  }
}
