import { decideAction } from '../policy/outbound.ts';
import { buildRuleContext, type AiFields } from './context.ts';
import { evaluateKeywordRule, type KeywordRule, type MatchResult } from './keyword.ts';
import { evaluateRule, type ActionType, type RuleDefinition, type TraceEntry } from './rules.ts';

export type DryRunResult = {
  keyword: MatchResult; dsl: { matched: boolean; trace: TraceEntry[] } | null; wouldAlert: boolean;
  actions: { type: ActionType; allowed: boolean; requiresApproval: boolean; reasons: string[] }[];
};

/** "What would happen if this message arrived?" Pure, side-effect free: powers the rule tester and the pre-activation review. */
export function dryRun(i: {
  keywordRule: KeywordRule; definition: RuleDefinition; text: string; now: Date; timeZone: string;
  contact?: { isBlocked?: boolean; optedOut?: boolean; tags?: string[] }; ai?: AiFields | null; tenantOutboundEnabled?: boolean;
}): DryRunResult {
  const keyword = evaluateKeywordRule(i.text, i.keywordRule);
  if (!keyword.matched) return { keyword, dsl: null, wouldAlert: false, actions: [] };
  const contact = { isBlocked: i.contact?.isBlocked ?? false, optedOut: i.contact?.optedOut ?? false, tags: i.contact?.tags ?? [] };
  const ctx = buildRuleContext({
    text: i.text, messageType: 'text', direction: 'INBOUND', isHistorical: false, keywordIntent: i.keywordRule.intent ?? null, match: keyword,
    ai: i.ai ?? null, contact, ids: { connectionId: 'dry-run', conversationId: 'dry-run', ruleId: i.keywordRule.id, radarId: null }, now: i.now, timeZone: i.timeZone,
  });
  const dsl = evaluateRule(i.definition, ctx);
  const actions = dsl.matched
    ? i.definition.actions.map((a) => ({ type: a.type, ...decideAction(a.type, { contactBlocked: contact.isBlocked, isHistorical: false, direction: 'INBOUND', tenantOutboundEnabled: i.tenantOutboundEnabled ?? false, webhookEndpointValidated: false }) })).map(({ type, allow, requiresApproval, reasons }) => ({ type, allowed: allow, requiresApproval, reasons }))
    : [];
  return { keyword, dsl, wouldAlert: dsl.matched, actions };
}
