import { createAiAnalyzer } from '../pipeline/ai-analyzer.ts';
import type { MessageAnalyzer } from '../pipeline/ports.ts';
import { OpenAICompatibleProvider } from './openai-compatible.ts';
import { RECOMMENDED_MODELS, AnthropicProvider, ProviderRouter, type AIProvider } from './provider.ts';

/**
 * Builds the process-wide AI stack from the environment. Nothing configured ⇒ null: AI is optional and the deterministic engine keeps working.
 *   AI_PROVIDER=anthropic (default): ANTHROPIC_API_KEY, AI_MODEL, AI_FALLBACK_MODEL
 *   AI_PROVIDER=openai-compatible : AI_BASE_URL (e.g. https://api.openai.com/v1 or http://localhost:11434/v1), AI_MODEL, AI_API_KEY (optional for local), AI_STRUCTURED=json_object (for servers without json_schema)
 * These env values are OPERATOR-trusted (localhost allowed). Tenant-supplied endpoints must pass assertSafeOutboundUrl instead.
 */
export function createAiFromEnv(env: Record<string, string | undefined>): { router: ProviderRouter; analyzer: MessageAnalyzer } | null {
  const kind = env['AI_PROVIDER'] ?? 'anthropic';
  const build = (model: string): AIProvider | null => {
    if (kind === 'openai-compatible') {
      const baseUrl = env['AI_BASE_URL'];
      return baseUrl ? new OpenAICompatibleProvider({ baseUrl, model, ...(env['AI_API_KEY'] ? { apiKey: env['AI_API_KEY'] } : {}), ...(env['AI_STRUCTURED'] === 'json_object' ? { structured: 'json_object' as const } : {}) }) : null;
    }
    return env['ANTHROPIC_API_KEY'] ? new AnthropicProvider({ apiKey: env['ANTHROPIC_API_KEY'], model }) : null;
  };
  const primaryModel = env['AI_MODEL'] ?? (kind === 'anthropic' ? RECOMMENDED_MODELS.highVolumeClassification : undefined);
  const primary = primaryModel ? build(primaryModel) : null;
  if (!primary) return null;
  const fb = env['AI_FALLBACK_MODEL'];
  const router = new ProviderRouter(primary, fb ? build(fb) : null);
  return { router, analyzer: createAiAnalyzer(router) };
}
