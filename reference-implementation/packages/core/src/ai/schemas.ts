import { runKeywordTests } from './draft-tests.ts';
import type { KeywordRule, Signal } from '../engine/keyword.ts';
import { PRIORITIES, type Priority } from '../engine/rules.ts';
import { asRec } from '../util/guards.ts';

export type AIMessageAnalysis = {
  intent: string; category: string; matchScore: number; modelConfidence: number; priority: Priority;
  matchedSignals: string[]; excludedSignals: string[]; explanation: string; needsHumanReview: boolean;
};

/** JSON Schema for provider-side constrained decoding. NOTE: providers support only a SUBSET (no min/max/length): ranges are enforced below. */
export const MESSAGE_ANALYSIS_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['intent', 'category', 'matchScore', 'modelConfidence', 'priority', 'matchedSignals', 'excludedSignals', 'explanation', 'needsHumanReview'],
  properties: {
    intent: { type: 'string' }, category: { type: 'string' }, matchScore: { type: 'integer' }, modelConfidence: { type: 'number' },
    priority: { type: 'string', enum: [...PRIORITIES] },
    matchedSignals: { type: 'array', items: { type: 'string' } }, excludedSignals: { type: 'array', items: { type: 'string' } },
    explanation: { type: 'string' }, needsHumanReview: { type: 'boolean' },
  },
} as const;

export type Validated<T> = { ok: true; value: T } | { ok: false; errors: string[] };

const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;
export const clean = (s: string, max: number): string => Array.from(s.replace(CTRL, '').trim()).slice(0, max).join('');
export const LABEL = /^[A-Z][A-Z0-9_]{1,63}$/;
export const exactKeys = (r: Record<string, unknown>, allowed: readonly string[], errors: string[]) => {
  for (const k of Object.keys(r)) if (!allowed.includes(k)) errors.push(`unexpected key '${k}'`);
};
export const strList = (v: unknown, name: string, maxItems: number, maxLen: number, errors: string[]): string[] => {
  if (!Array.isArray(v) || v.length > maxItems || !v.every((x) => typeof x === 'string')) { errors.push(`${name}: array of ≤${maxItems} strings required`); return []; }
  return v.map((x) => clean(x as string, maxLen)).filter((x) => x.length > 0);
};

/** Strict: unknown keys, wrong types and out-of-range numbers are REJECTED (never silently repaired). */
export function validateMessageAnalysis(input: unknown): Validated<AIMessageAnalysis> {
  const errors: string[] = [];
  const r = asRec(input);
  if (!r) return { ok: false, errors: ['analysis must be an object'] };
  exactKeys(r, MESSAGE_ANALYSIS_SCHEMA.required, errors);
  const intent = typeof r['intent'] === 'string' ? r['intent'] : '';
  const category = typeof r['category'] === 'string' ? r['category'] : '';
  if (!LABEL.test(intent)) errors.push('intent must be UPPER_SNAKE_CASE');
  if (!LABEL.test(category)) errors.push('category must be UPPER_SNAKE_CASE');
  const ms = r['matchScore'];
  if (typeof ms !== 'number' || !Number.isInteger(ms) || ms < 0 || ms > 100) errors.push('matchScore must be an integer 0..100');
  const mc = r['modelConfidence'];
  if (typeof mc !== 'number' || !(mc >= 0 && mc <= 1)) errors.push('modelConfidence must be 0..1');
  const pr = r['priority'];
  if (typeof pr !== 'string' || !(PRIORITIES as readonly string[]).includes(pr)) errors.push('priority invalid');
  if (typeof r['explanation'] !== 'string') errors.push('explanation must be a string');
  if (typeof r['needsHumanReview'] !== 'boolean') errors.push('needsHumanReview must be boolean');
  const matchedSignals = strList(r['matchedSignals'], 'matchedSignals', 10, 80, errors);
  const excludedSignals = strList(r['excludedSignals'], 'excludedSignals', 10, 80, errors);
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      intent, category, matchScore: ms as number, modelConfidence: mc as number, priority: pr as Priority,
      matchedSignals, excludedSignals, explanation: clean(r['explanation'] as string, 400), needsHumanReview: r['needsHumanReview'] as boolean,
    },
  };
}

export type RuleDraftCase = { text: string; shouldMatch: boolean };
export type RuleDraft = {
  intent: string; description: string; keywords: string[]; synonyms: string[]; excludedPhrases: string[];
  positiveSignals: Signal[]; negativeSignals: Signal[];
  requiredContext: { mode: 'NONE' | 'BEFORE' | 'AFTER' | 'BOTH'; before: string[]; after: string[] };
  matchThreshold: number; suggestedPriority: Priority; testCases: RuleDraftCase[];
};

const signalSchema = { type: 'object', additionalProperties: false, required: ['phrase', 'weight'], properties: { phrase: { type: 'string' }, weight: { type: 'integer' } } } as const;
/** NOTE: no `activate`/`status` field exists: an AI draft can never enable itself. */
export const RULE_DRAFT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['intent', 'description', 'keywords', 'synonyms', 'excludedPhrases', 'positiveSignals', 'negativeSignals', 'requiredContext', 'matchThreshold', 'suggestedPriority', 'testCases'],
  properties: {
    intent: { type: 'string' }, description: { type: 'string' },
    keywords: { type: 'array', items: { type: 'string' } }, synonyms: { type: 'array', items: { type: 'string' } }, excludedPhrases: { type: 'array', items: { type: 'string' } },
    positiveSignals: { type: 'array', items: signalSchema }, negativeSignals: { type: 'array', items: signalSchema },
    requiredContext: {
      type: 'object', additionalProperties: false, required: ['mode', 'before', 'after'],
      properties: { mode: { type: 'string', enum: ['NONE', 'BEFORE', 'AFTER', 'BOTH'] }, before: { type: 'array', items: { type: 'string' } }, after: { type: 'array', items: { type: 'string' } } },
    },
    matchThreshold: { type: 'integer' }, suggestedPriority: { type: 'string', enum: [...PRIORITIES] },
    testCases: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'shouldMatch'], properties: { text: { type: 'string' }, shouldMatch: { type: 'boolean' } } } },
  },
} as const;

export function signals(v: unknown, name: string, errors: string[]): Signal[] {
  if (!Array.isArray(v) || v.length > 20) { errors.push(`${name}: array ≤20 required`); return []; }
  const out: Signal[] = [];
  v.forEach((x, i) => {
    const r = asRec(x);
    if (!r || typeof r['phrase'] !== 'string' || typeof r['weight'] !== 'number' || !Number.isInteger(r['weight']) || r['weight'] < 1 || r['weight'] > 30) { errors.push(`${name}[${i}] invalid (phrase + integer weight 1..30)`); return; }
    exactKeys(r, ['phrase', 'weight'], errors);
    const phrase = clean(r['phrase'], 80);
    if (phrase) out.push({ phrase, weight: r['weight'] });
  });
  return out;
}

export function validateRuleDraft(input: unknown): Validated<RuleDraft> {
  const errors: string[] = [];
  const r = asRec(input);
  if (!r) return { ok: false, errors: ['draft must be an object'] };
  exactKeys(r, RULE_DRAFT_SCHEMA.required, errors);
  const intent = typeof r['intent'] === 'string' ? r['intent'] : '';
  if (!LABEL.test(intent)) errors.push('intent must be UPPER_SNAKE_CASE');
  if (typeof r['description'] !== 'string') errors.push('description must be a string');
  const keywords = strList(r['keywords'], 'keywords', 30, 80, errors);
  if (keywords.length === 0) errors.push('keywords: at least one required');
  const synonyms = strList(r['synonyms'], 'synonyms', 30, 80, errors);
  const excludedPhrases = strList(r['excludedPhrases'], 'excludedPhrases', 30, 80, errors);
  const positiveSignals = signals(r['positiveSignals'], 'positiveSignals', errors);
  const negativeSignals = signals(r['negativeSignals'], 'negativeSignals', errors);
  const rc = asRec(r['requiredContext']);
  const mode = rc?.['mode'];
  if (!rc || typeof mode !== 'string' || !['NONE', 'BEFORE', 'AFTER', 'BOTH'].includes(mode)) errors.push('requiredContext.mode invalid');
  const before = rc ? strList(rc['before'], 'requiredContext.before', 20, 80, errors) : [];
  const after = rc ? strList(rc['after'], 'requiredContext.after', 20, 80, errors) : [];
  const mt = r['matchThreshold'];
  if (typeof mt !== 'number' || !Number.isInteger(mt) || mt < 40 || mt > 100) errors.push('matchThreshold must be an integer 40..100');
  const sp = r['suggestedPriority'];
  if (typeof sp !== 'string' || !(PRIORITIES as readonly string[]).includes(sp)) errors.push('suggestedPriority invalid');
  const tcRaw = Array.isArray(r['testCases']) ? r['testCases'] : null;
  const testCases: RuleDraftCase[] = [];
  if (!tcRaw || tcRaw.length > 40) errors.push('testCases: array ≤40 required');
  else tcRaw.forEach((x, i) => {
    const c = asRec(x);
    if (!c || typeof c['text'] !== 'string' || typeof c['shouldMatch'] !== 'boolean') { errors.push(`testCases[${i}] invalid`); return; }
    testCases.push({ text: clean(c['text'], 500), shouldMatch: c['shouldMatch'] });
  });
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      intent, description: clean(r['description'] as string, 500), keywords, synonyms, excludedPhrases, positiveSignals, negativeSignals,
      requiredContext: { mode: mode as RuleDraft['requiredContext']['mode'], before, after }, matchThreshold: mt as number, suggestedPriority: sp as Priority, testCases,
    },
  };
}

export function draftToKeywordRule(d: RuleDraft, id: string): KeywordRule {
  return {
    id, intent: d.intent, keywords: d.keywords, synonyms: d.synonyms, excludedPhrases: d.excludedPhrases,
    positiveSignals: d.positiveSignals, negativeSignals: d.negativeSignals, contextMode: d.requiredContext.mode,
    requireBefore: d.requiredContext.before, requireAfter: d.requiredContext.after, threshold: d.matchThreshold,
  };
}

export { runKeywordTests as runDraftTests };
