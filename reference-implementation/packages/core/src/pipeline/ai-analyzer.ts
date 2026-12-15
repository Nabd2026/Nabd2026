import { PROMPT_VERSION, buildClassificationPrompt } from '../ai/guard.ts';
import type { ProviderRouter } from '../ai/provider.ts';
import { MESSAGE_ANALYSIS_SCHEMA, validateMessageAnalysis } from '../ai/schemas.ts';
import type { MessageAnalyzer } from './ports.ts';

export class AiAnalysisError extends Error {
  readonly kind: 'INVALID_OUTPUT';
  readonly details: string[];
  constructor(kind: 'INVALID_OUTPUT', details: string[]) { super(`AI analysis failed: ${kind}`); this.name = 'AiAnalysisError'; this.kind = kind; this.details = details; }
}

/**
 * Glue: redact → fence untrusted text → constrained generation → STRICT validation.
 * AI output is a SUGGESTION: injection signals force `needsHumanReview`, and nothing here can trigger an action by itself.
 */
export function createAiAnalyzer(router: ProviderRouter, opts: { timeoutMs?: number; maxChars?: number } = {}): MessageAnalyzer {
  return {
    async analyze(input) {
      const built = buildClassificationPrompt({ task: 'CLASSIFY', message: input.text, intentHints: input.intentHints, ruleSummary: input.ruleSummary, ...(opts.maxChars ? { maxChars: opts.maxChars } : {}) });
      const res = await router.generate<unknown>({
        task: 'CLASSIFY', systemVersion: PROMPT_VERSION, system: built.system, user: built.user, schemaName: 'message_analysis',
        schema: MESSAGE_ANALYSIS_SCHEMA as unknown as Record<string, unknown>, timeoutMs: opts.timeoutMs ?? 15_000, maxTokens: 512,
      });
      const v = validateMessageAnalysis(res.data);
      if (!v.ok) throw new AiAnalysisError('INVALID_OUTPUT', v.errors);
      const analysis = built.injectionSignals.length > 0 ? { ...v.value, needsHumanReview: true } : v.value;
      return {
        analysis,
        meta: { provider: res.provider, model: res.model, promptVersion: PROMPT_VERSION, usage: res.usage, injectionSignals: built.injectionSignals, redactionCounts: built.redactionCounts },
      };
    },
  };
}

