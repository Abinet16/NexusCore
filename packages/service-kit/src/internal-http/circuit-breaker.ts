/**
 * Minimal circuit breaker (ADR-0014): opens after `failureThreshold` failures within `windowMs`,
 * rejects immediately while open, lets one trial call through after `halfOpenAfterMs` (half-open);
 * trial success closes it, trial failure re-opens it.
 */
export type BreakerState = 'closed' | 'open' | 'half_open';

export interface CircuitBreakerOptions {
  failureThreshold: number;
  windowMs: number;
  halfOpenAfterMs: number;
  now?: () => number;
}

export const DEFAULT_BREAKER: Omit<CircuitBreakerOptions, 'now'> = {
  failureThreshold: 5,
  windowMs: 10_000,
  halfOpenAfterMs: 15_000,
};

export class CircuitBreaker {
  private failures: number[] = [];
  private openedAt: number | null = null;
  private trialInFlight = false;
  private readonly now: () => number;

  constructor(private readonly options: CircuitBreakerOptions) {
    this.now = options.now ?? Date.now;
  }

  get state(): BreakerState {
    if (this.openedAt === null) return 'closed';
    return this.now() - this.openedAt >= this.options.halfOpenAfterMs ? 'half_open' : 'open';
  }

  /** Whether a call may proceed now (reserves the half-open trial slot). */
  tryAcquire(): boolean {
    const state = this.state;
    if (state === 'closed') return true;
    if (state === 'half_open' && !this.trialInFlight) {
      this.trialInFlight = true;
      return true;
    }
    return false;
  }

  onSuccess(): void {
    this.failures = [];
    this.openedAt = null;
    this.trialInFlight = false;
  }

  onFailure(): void {
    const t = this.now();
    if (this.openedAt !== null) {
      // failed half-open trial → re-open
      this.openedAt = t;
      this.trialInFlight = false;
      return;
    }
    this.failures = this.failures.filter((f) => t - f < this.options.windowMs);
    this.failures.push(t);
    if (this.failures.length >= this.options.failureThreshold) {
      this.openedAt = t;
      this.failures = [];
    }
  }
}
