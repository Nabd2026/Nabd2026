export type Jitter = 'full' | 'equal' | 'none';

/** Exponential backoff. attempt=1 → base. `full` jitter (default) is the AWS-recommended choice against thundering herds. */
export function backoffDelayMs(attempt: number, opts: { baseMs?: number; maxMs?: number; jitter?: Jitter } = {}, rng: () => number = Math.random): number {
  const base = opts.baseMs ?? 500;
  const max = opts.maxMs ?? 60_000;
  const exp = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  const jitter = opts.jitter ?? 'full';
  if (jitter === 'none') return exp;
  if (jitter === 'equal') return Math.floor(exp / 2 + rng() * (exp / 2));
  return Math.floor(rng() * exp);
}

export type RetryOptions = {
  attempts: number; baseMs?: number; maxMs?: number; jitter?: Jitter;
  isRetryable?: (e: unknown) => boolean; sleep?: (ms: number) => Promise<void>; rng?: () => number;
};

/** BOUNDED retry: never infinite, non-retryable errors surface immediately. */
export async function retry<T>(fn: (attempt: number) => Promise<T>, o: RetryOptions): Promise<T> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let last: unknown;
  for (let attempt = 1; attempt <= o.attempts; attempt++) {
    try { return await fn(attempt); } catch (e) {
      last = e;
      if (o.isRetryable && !o.isRetryable(e)) throw e;
      if (attempt < o.attempts) await sleep(backoffDelayMs(attempt, { baseMs: o.baseMs, maxMs: o.maxMs, jitter: o.jitter }, o.rng));
    }
  }
  throw last;
}

export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';
export class CircuitOpenError extends Error {
  constructor() { super('Circuit breaker is open'); this.name = 'CircuitOpenError'; }
}

export class CircuitBreaker {
  #failures = 0;
  #openedAt = 0;
  #opened = false;
  #halfOpenInFlight = 0;
  readonly #threshold: number;
  readonly #openMs: number;
  readonly #halfOpenMax: number;
  readonly #now: () => number;

  constructor(opts: { failureThreshold?: number; openMs?: number; halfOpenMax?: number; now?: () => number } = {}) {
    this.#threshold = opts.failureThreshold ?? 5;
    this.#openMs = opts.openMs ?? 30_000;
    this.#halfOpenMax = opts.halfOpenMax ?? 1;
    this.#now = opts.now ?? Date.now;
  }

  get state(): BreakerState {
    if (!this.#opened) return 'CLOSED';
    return this.#now() - this.#openedAt >= this.#openMs ? 'HALF_OPEN' : 'OPEN';
  }

  snapshot(): { state: BreakerState; failures: number } {
    return { state: this.state, failures: this.#failures };
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    const s = this.state;
    if (s === 'OPEN') throw new CircuitOpenError();
    const probe = s === 'HALF_OPEN';
    if (probe) {
      if (this.#halfOpenInFlight >= this.#halfOpenMax) throw new CircuitOpenError();
      this.#halfOpenInFlight++;
    }
    try {
      const r = await fn();
      this.#failures = 0;
      this.#opened = false;
      return r;
    } catch (e) {
      this.#failures++;
      if (probe || this.#failures >= this.#threshold) { this.#opened = true; this.#openedAt = this.#now(); }
      throw e;
    } finally {
      if (probe) this.#halfOpenInFlight--;
    }
  }
}
