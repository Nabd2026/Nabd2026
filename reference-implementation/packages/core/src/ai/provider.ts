import { CircuitBreaker } from '../resilience/index.ts';
import { asArr, asNum, asRec, asStr } from '../util/guards.ts';

export type AITask = 'INTENT' | 'CLASSIFY' | 'SUMMARIZE' | 'SUGGEST_RULE';
export type AIProviderRequest = {
  task: AITask; systemVersion: string; system: string; user: string; schemaName: string;
  schema: Record<string, unknown>; timeoutMs: number; maxTokens?: number;
};
export type AIUsage = { inputTokens: number | null; outputTokens: number | null };
export type AIResult<T> = { data: T; usage: AIUsage; model: string; latencyMs: number };

export interface AIProvider {
  readonly name: string;
  healthCheck(): Promise<{ ok: boolean; latencyMs?: number; reason?: string }>;
  generateStructured<T = unknown>(req: AIProviderRequest): Promise<AIResult<T>>;
  embed?(texts: string[]): Promise<number[][]>;
}

export type AIErrorKind = 'HTTP' | 'TIMEOUT' | 'NETWORK' | 'REFUSAL' | 'TRUNCATED' | 'BAD_JSON' | 'CIRCUIT_OPEN';
export class AIProviderError extends Error {
  readonly kind: AIErrorKind;
  readonly status: number | null;
  readonly retryable: boolean;
  constructor(kind: AIErrorKind, message: string, o: { status?: number | null; retryable: boolean }) {
    super(message); // NEVER put response bodies, prompts or keys in here
    this.name = 'AIProviderError';
    this.kind = kind;
    this.status = o.status ?? null;
    this.retryable = o.retryable;
  }
}

/** Suggested defaults (override via AI_MODEL): cheap + fast for high-volume classification, stronger for rule drafting. */
export const RECOMMENDED_MODELS = { highVolumeClassification: 'claude-haiku-5-5', ruleDrafting: 'claude-sonnet-5-5' } as const;

export type AnthropicConfig = {
  apiKey: string; model: string; baseUrl?: string; anthropicVersion?: string; fetchImpl?: typeof fetch;
  /** GA structured outputs via `output_config.format` (no beta header). Disable only for models that reject it. */
  useOutputConfig?: boolean; now?: () => number;
};

export class AnthropicProvider implements AIProvider {
  readonly name: string;
  readonly #apiKey: string;
  readonly #model: string;
  readonly #baseUrl: string;
  readonly #version: string;
  readonly #fetch: typeof fetch;
  readonly #useOutputConfig: boolean;
  readonly #now: () => number;

  constructor(cfg: AnthropicConfig) {
    if (!cfg.apiKey) throw new Error('AnthropicProvider: apiKey is required');
    this.name = `anthropic:${cfg.model}`;
    this.#apiKey = cfg.apiKey;
    this.#model = cfg.model;
    this.#baseUrl = (cfg.baseUrl ?? 'https://api.anthropic.com').replace(/\/+$/, '');
    this.#version = cfg.anthropicVersion ?? '2023-06-01';
    this.#fetch = cfg.fetchImpl ?? fetch;
    this.#useOutputConfig = cfg.useOutputConfig ?? true;
    this.#now = cfg.now ?? Date.now;
  }

  async generateStructured<T = unknown>(req: AIProviderRequest): Promise<AIResult<T>> {
    const started = this.#now();
    const body: Record<string, unknown> = {
      model: this.#model, max_tokens: req.maxTokens ?? 1024, system: req.system, messages: [{ role: 'user', content: req.user }],
    };
    if (this.#useOutputConfig) body['output_config'] = { format: { type: 'json_schema', schema: req.schema } };

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), req.timeoutMs);
    let json: unknown;
    try {
      const res = await this.#fetch(`${this.#baseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': this.#apiKey, 'anthropic-version': this.#version },
        body: JSON.stringify(body), signal: ctl.signal,
      });
      if (!res.ok) throw new AIProviderError('HTTP', `AI provider HTTP ${res.status}`, { status: res.status, retryable: res.status === 429 || res.status >= 500 });
      json = await res.json();
    } catch (e) {
      if (e instanceof AIProviderError) throw e;
      const aborted = asStr(asRec(e)?.['name']) === 'AbortError';
      throw new AIProviderError(aborted ? 'TIMEOUT' : 'NETWORK', aborted ? 'AI request timed out' : 'AI network error', { retryable: true });
    } finally {
      clearTimeout(timer);
    }

    const r = asRec(json) ?? {};
    const stop = asStr(r['stop_reason']);
    if (stop === 'refusal') throw new AIProviderError('REFUSAL', 'AI provider refused the request', { retryable: false });
    if (stop === 'max_tokens') throw new AIProviderError('TRUNCATED', 'AI output truncated (max_tokens)', { retryable: false });
    const text = asArr(r['content']).map(asRec).filter((b) => b?.['type'] === 'text').map((b) => asStr(b?.['text']) ?? '').join('');
    let data: unknown;
    try { data = JSON.parse(text); } catch { throw new AIProviderError('BAD_JSON', 'AI returned non-JSON output', { retryable: false }); }
    const usage = asRec(r['usage']);
    return {
      data: data as T, model: asStr(r['model']) ?? this.#model, latencyMs: this.#now() - started,
      usage: { inputTokens: asNum(usage?.['input_tokens']), outputTokens: asNum(usage?.['output_tokens']) },
    };
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs?: number; reason?: string }> {
    try {
      const r = await this.generateStructured<{ ok?: boolean }>({
        task: 'INTENT', systemVersion: 'health', system: 'Reply with the JSON {"ok": true}.', user: 'ping', schemaName: 'health', timeoutMs: 8000, maxTokens: 32,
        schema: { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } },
      });
      return { ok: r.data.ok === true, latencyMs: r.latencyMs };
    } catch (e) {
      return { ok: false, reason: e instanceof AIProviderError ? `${e.kind}${e.status ? `:${e.status}` : ''}` : 'UNKNOWN' };
    }
  }
}

export class AIUnavailableError extends Error {
  readonly causes: unknown[];
  constructor(causes: unknown[]) { super('All AI providers unavailable'); this.name = 'AIUnavailableError'; this.causes = causes; }
}

/** Primary → at most ONE fallback hop. No loops, per-provider circuit breakers, refusals never trigger fallback. */
export class ProviderRouter {
  readonly #primary: AIProvider;
  readonly #fallback: AIProvider | null;
  readonly #breakers = new Map<string, CircuitBreaker>();
  readonly #breakerOpts: ConstructorParameters<typeof CircuitBreaker>[0];

  constructor(primary: AIProvider, fallback: AIProvider | null = null, breakerOpts: ConstructorParameters<typeof CircuitBreaker>[0] = {}) {
    this.#primary = primary;
    this.#fallback = fallback;
    this.#breakerOpts = breakerOpts;
  }

  #breaker(name: string): CircuitBreaker {
    let b = this.#breakers.get(name);
    if (!b) { b = new CircuitBreaker(this.#breakerOpts); this.#breakers.set(name, b); }
    return b;
  }

  async generate<T = unknown>(req: AIProviderRequest): Promise<AIResult<T> & { provider: string; usedFallback: boolean }> {
    const causes: unknown[] = [];
    const attempt = async (p: AIProvider, usedFallback: boolean) => {
      const r = await this.#breaker(p.name).execute(() => p.generateStructured<T>(req));
      return { ...r, provider: p.name, usedFallback };
    };
    try { return await attempt(this.#primary, false); } catch (e) {
      causes.push(e);
      if (e instanceof AIProviderError && e.kind === 'REFUSAL') throw new AIUnavailableError(causes);
    }
    if (this.#fallback && this.#fallback.name !== this.#primary.name) {
      try { return await attempt(this.#fallback, true); } catch (e) { causes.push(e); }
    }
    throw new AIUnavailableError(causes);
  }

  states(): Record<string, string> {
    return Object.fromEntries([...this.#breakers].map(([k, v]) => [k, v.state]));
  }
}

