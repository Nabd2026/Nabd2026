import type { MatchResult } from './keyword.ts';
import { localTimeParts, type Priority, type RuleContext } from './rules.ts';

export type AiFields = { intent: string; category: string; modelConfidence: number; priority: Priority };

/** The ONE place that turns "a message + its match + its contact" into the whitelisted rule context (worker and dry-run share it). */
export function buildRuleContext(i: {
  text: string; messageType: string; direction: 'INBOUND' | 'OUTBOUND'; isHistorical: boolean; keywordIntent: string | null;
  match: Pick<MatchResult, 'matchScore'>; ai: AiFields | null; contact: { isBlocked: boolean; optedOut: boolean; tags: readonly string[] };
  ids: { connectionId: string; conversationId: string; ruleId: string; radarId: string | null }; now: Date; timeZone: string;
}): RuleContext {
  return {
    message: {
      ...(i.ai ? { intent: i.ai.intent, category: i.ai.category, modelConfidence: i.ai.modelConfidence, priority: i.ai.priority } : i.keywordIntent ? { intent: i.keywordIntent } : {}),
      matchScore: i.match.matchScore, type: i.messageType, direction: i.direction, text: i.text, isHistorical: i.isHistorical,
    },
    contact: { isBlocked: i.contact.isBlocked, optedOut: i.contact.optedOut, tags: [...i.contact.tags] },
    connection: { id: i.ids.connectionId }, conversation: { id: i.ids.conversationId }, rule: { id: i.ids.ruleId },
    ...(i.ids.radarId ? { radar: { id: i.ids.radarId } } : {}), time: localTimeParts(i.now, i.timeZone),
  };
}
