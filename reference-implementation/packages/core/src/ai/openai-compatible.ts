import { asArr, asNum, asRec, asStr } from '../util/guards.ts';
import { AIProviderError, type AIProvider, type AIProviderRequest, type AIResult } from './provider.ts';

export type OpenAICompatibleConfig = {
  model: string; baseUrl: string; apiKey?: string;
  /** `json_schema` (strict structured outputs) or `json_object` (for servers without schema support: the schema is put in the prompt). */
  structured?: 'json_schema' | 'json_object';
  /** Newer OpenAI models require `max_completion_tokens`; most compatible servers (Ollama, vLLM, LM Studio) use `max_tokens`. */
  maxTokensParam?: 'max_tokens' | 'max_completion_tokens';
  fetchImpl?: typeof fetch; now?: () => number; label?: string;
};

/** Chat Completions client for OpenAI and every OpenAI-compatible server (Ollama, vLLM, LM Studio …): the route for LOCAL models. */
export class OpenAICompatibleProvider implements AIProvider {
  readonly name: string;
  readonly #cfg: Required<Pick<OpenAICompatibleConfig, 'model' | 'baseUrl' | 'structured' | 'maxTokensParam'>> & { apiKey: string | null; fetch: typeof fetch; now: () => number };

  constructor(cfg: OpenAICompatibleConfig) {
    if (!cfg.model || !cfg.baseUrl) throw new Error('OpenAICompatibleProvider: model and baseUrl are required');
    const baseUrl = cfg.baseUrl.replace(/\/+$/, '');
    this.name = `openai-compatible:${cfg.label ?? new URL(baseUrl).host}:${cfg.model}`;
    this.#cfg = { model: cfg.model, baseUrl, apiKey: cfg.apiKey ?? null, structured: cfg.structured ?? 'json_schema', maxTokensParam: cfg.maxTokensParam ?? 'max_tokens', fetch: cfg.fetchImpl ?? fetch, now: cfg.now ?? Date.now };
  }

  async generateStructured<T = unknown>(req: AIProviderRequest): Promise<AIResult<T>> {
    const c = this.#cfg;
    const started = c.now();
    const system = c.structured === 'json_object' ? `${req.system}\nReturn ONLY a JSON object that matches this JSON Schema:\n${JSON.stringify(req.schema)}` : req.system;
    const body: Record<string, unknown> = {
      model: c.model, temperature: 0, [c.maxTokensParam]: req.maxTokens ?? 1024,
      messages: [{ role: 'system', content: system }, { role: 'user', content: req.user }],
      response_format: c.structured === 'json_schema' ? { type: 'json_schema', json_schema: { name: req.schemaName, strict: true, schema: req.schema } } : { type: 'json_object' },
    };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), req.timeoutMs);
    let json: unknown;
    try {
      const res = await c.fetch(`${c.baseUrl}/chat/completions`, {
        method: 'POST', signal: ctl.signal, body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', ...(c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {}) },
      });
      if (!res.ok) throw new AIProviderError('HTTP', `AI provider HTTP ${res.status}`, { status: res.status, retryable: res.status === 429 || res.status >= 500 });
      json = await res.json();
    } catch (e) {
      if (e instanceof AIProviderError) throw e;
      const aborted = asStr(asRec(e)?.['name']) === 'AbortError';
      throw new AIProviderError(aborted ? 'TIMEOUT' : 'NETWORK', aborted ? 'AI request timed out' : 'AI network error', { retryable: true });
    } finally { clearTimeout(timer); }

    const choice = asRec(asArr(asRec(json)?.['choices'])[0]);
    const message = asRec(choice?.['message']);
    const finish = asStr(choice?.['finish_reason']);
    if (asStr(message?.['refusal']) || finish === 'content_filter') throw new AIProviderError('REFUSAL', 'AI provider refused the request', { retryable: false });
    if (finish === 'length') throw new AIProviderError('TRUNCATED', 'AI output truncated (max tokens)', { retryable: false });
    let data: unknown;
    try { data = JSON.parse(asStr(message?.['content']) ?? ''); } catch { throw new AIProviderError('BAD_JSON', 'AI returned non-JSON output', { retryable: false }); }
    const usage = asRec(asRec(json)?.['usage']);
    return { data: data as T, model: asStr(asRec(json)?.['model']) ?? c.model, latencyMs: c.now() - started, usage: { inputTokens: asNum(usage?.['prompt_tokens']), outputTokens: asNum(usage?.['completion_tokens']) } };
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs?: number; reason?: string }> {
    try {
      const r = await this.generateStructured<{ ok?: boolean }>({
        task: 'INTENT', systemVersion: 'health', system: 'Reply with the JSON {"ok": true}.', user: 'ping', schemaName: 'health', timeoutMs: 8000, maxTokens: 32,
        schema: { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } },
      });
      return { ok: r.data.ok === true, latencyMs: r.latencyMs };
    } catch (e) { return { ok: false, reason: e instanceof AIProviderError ? `${e.kind}${e.status ? `:${e.status}` : ''}` : 'UNKNOWN' }; }
  }
}
