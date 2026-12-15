import { PROMPT_VERSION, buildRuleDraftPrompt } from './guard.ts';
import type { ProviderRouter } from './provider.ts';
import { RULE_DRAFT_SCHEMA, draftToKeywordRule, runDraftTests, validateRuleDraft } from './schemas.ts';

export class RadarDraftError extends Error {
  readonly details: string[];
  constructor(details: string[]) { super('Radar draft rejected: invalid model output'); this.name = 'RadarDraftError'; this.details = details; }
}

/**
 * Smart Radar step 1: the model DRAFTS a rule from the operator's description (+ optional examples). The draft is validated, converted to a
 * keyword rule and immediately TESTED against its own cases. Nothing here can activate anything: activation needs a human (radarActivationGate + DB trigger).
 */
export async function draftRadarRule(router: ProviderRouter, i: { description: string; examples?: string[]; ruleId: string }) {
  const p = buildRuleDraftPrompt(i);
  const res = await router.generate<unknown>({
    task: 'SUGGEST_RULE', systemVersion: PROMPT_VERSION, system: p.system, user: p.user, schemaName: 'rule_draft',
    schema: RULE_DRAFT_SCHEMA as unknown as Record<string, unknown>, timeoutMs: 30_000, maxTokens: 2048,
  });
  const v = validateRuleDraft(res.data);
  if (!v.ok) throw new RadarDraftError(v.errors);
  const rule = draftToKeywordRule(v.value, i.ruleId);
  return { draft: v.value, rule, report: runDraftTests(rule, v.value.testCases), injectionSignals: p.injectionSignals, meta: { provider: res.provider, model: res.model, promptVersion: PROMPT_VERSION, usage: res.usage } };
}
