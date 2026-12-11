/** Provider lookup by key and currency routing (BILLING §4.2: USD → stripe, ETB → chapa, then arifpay). */
import type { PaymentProvider, PaymentProviderKey } from '@nexuscore/contracts';

/** Preference order when several registered providers support a currency. */
export const ROUTING_PREFERENCE: readonly PaymentProviderKey[] = ['stripe', 'chapa', 'arifpay', 'manual'];

export class PaymentProviderRegistry {
  private readonly byKey = new Map<PaymentProviderKey, PaymentProvider>();

  constructor(providers: readonly PaymentProvider[]) {
    for (const p of providers) {
      if (this.byKey.has(p.key)) throw new Error(`Duplicate payment provider "${p.key}".`);
      this.byKey.set(p.key, p);
    }
  }

  get(key: PaymentProviderKey): PaymentProvider | undefined {
    return this.byKey.get(key);
  }

  keys(): PaymentProviderKey[] {
    return [...this.byKey.keys()];
  }

  supports(key: PaymentProviderKey, currency: string): boolean {
    return this.byKey.get(key)?.capabilities.currencies.includes(currency.toUpperCase()) ?? false;
  }

  /** Default provider for a currency (never `manual`, which is admin-recorded only). */
  forCurrency(currency: string): PaymentProvider | undefined {
    return ROUTING_PREFERENCE.filter((k) => k !== 'manual')
      .map((k) => this.byKey.get(k))
      .find((p) => p?.capabilities.currencies.includes(currency.toUpperCase()));
  }
}
