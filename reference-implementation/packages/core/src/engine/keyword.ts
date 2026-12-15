import { editDistance, findPhrase, maxEditsFor, normalizeText, tokenize, type NormalizeOptions } from '../text/arabic.ts';

export const MATCH_MODES = ['EXACT', 'NORMALIZED', 'SYNONYM', 'PARTIAL', 'FUZZY', 'SEMANTIC'] as const;
export type MatchMode = (typeof MATCH_MODES)[number];
export type Signal = { phrase: string; weight: number };

export type KeywordRule = {
  id: string;
  intent?: string;
  keywords: string[];
  synonyms?: string[];
  modes?: MatchMode[];
  contextMode?: 'NONE' | 'BEFORE' | 'AFTER' | 'BOTH';
  requireBefore?: string[];
  requireAfter?: string[];
  positiveSignals?: Signal[];
  negativeSignals?: Signal[];
  excludedPhrases?: string[];
  threshold?: number;
  normalize?: NormalizeOptions;
};

export type ScoringWeights = {
  base: Record<'EXACT' | 'NORMALIZED' | 'SYNONYM' | 'PARTIAL', number>;
  fuzzyMin: number; fuzzyMax: number; extraKeywordBonus: number; extraKeywordBonusCap: number;
  positiveCap: number; negativeCap: number; defaultThreshold: number;
};
export const DEFAULT_WEIGHTS: ScoringWeights = {
  base: { EXACT: 98, NORMALIZED: 90, SYNONYM: 82, PARTIAL: 68 },
  fuzzyMin: 55, fuzzyMax: 80, extraKeywordBonus: 3, extraKeywordBonusCap: 9, positiveCap: 25, negativeCap: 60, defaultThreshold: 60,
};

/** `matchScore` (relevance 0..100) and `keywordSimilarity` (0..1) are DIFFERENT things. `modelConfidence` lives elsewhere (AI). */
export type MatchResult = {
  ruleId: string; matched: boolean; matchScore: number; matchType: MatchMode | null; keywordSimilarity: number;
  matchedKeywords: string[]; matchedSignals: string[]; excludedSignals: string[]; excludedBy: string | null; contextOk: boolean; explanation: string[];
};

type Hit = { mode: MatchMode; score: number; similarity: number; start: number; end: number; keyword: string };
const DEFAULT_MODES: readonly MatchMode[] = ['EXACT', 'NORMALIZED', 'SYNONYM', 'PARTIAL', 'FUZZY'];

function bestHit(norm: string, tokens: string[], keyword: string, isSynonym: boolean, modes: readonly MatchMode[], w: ScoringWeights, nopts: NormalizeOptions | undefined): Hit | null {
  const nk = normalizeText(keyword, nopts);
  const kt = tokenize(nk);
  if (kt.length === 0) return null;
  const has = (m: MatchMode) => modes.includes(m);
  const hits: Hit[] = [];

  if (!isSynonym && has('EXACT') && norm === nk) hits.push({ mode: 'EXACT', score: w.base.EXACT, similarity: 1, start: 0, end: tokens.length, keyword });
  const at = findPhrase(tokens, kt);
  if (at >= 0) {
    if (isSynonym ? has('SYNONYM') : has('NORMALIZED')) {
      const exactTokens = tokens.slice(at, at + kt.length).join(' ') === nk;
      hits.push({ mode: isSynonym ? 'SYNONYM' : 'NORMALIZED', score: isSynonym ? w.base.SYNONYM : w.base.NORMALIZED, similarity: exactTokens ? 1 : 0.95, start: at, end: at + kt.length, keyword });
    }
  } else if (has('PARTIAL') && norm.includes(nk)) {
    hits.push({ mode: 'PARTIAL', score: w.base.PARTIAL, similarity: Math.min(0.9, nk.length / Math.max(nk.length + 2, 1)), start: 0, end: tokens.length, keyword });
  }
  if (hits.length === 0 && has('FUZZY')) {
    const budget = maxEditsFor(nk.length);
    if (budget > 0) {
      for (let i = 0; i + kt.length <= tokens.length; i++) {
        const win = tokens.slice(i, i + kt.length).join(' ');
        const d = editDistance(win, nk, budget);
        if (d <= budget) {
          const sim = 1 - d / Math.max(win.length, nk.length);
          hits.push({ mode: 'FUZZY', score: Math.round(w.fuzzyMin + (w.fuzzyMax - w.fuzzyMin) * sim), similarity: sim, start: i, end: i + kt.length, keyword });
        }
      }
    }
  }
  return hits.sort((a, b) => b.score - a.score)[0] ?? null;
}

const includesPhrase = (tokens: string[], phrase: string, nopts: NormalizeOptions | undefined): boolean => findPhrase(tokens, tokenize(normalizeText(phrase, nopts))) >= 0;

export function evaluateKeywordRule(text: string, rule: KeywordRule, weights: ScoringWeights = DEFAULT_WEIGHTS): MatchResult {
  const nopts = rule.normalize;
  const norm = normalizeText(text, nopts);
  const tokens = tokenize(norm);
  const result: MatchResult = {
    ruleId: rule.id, matched: false, matchScore: 0, matchType: null, keywordSimilarity: 0, matchedKeywords: [],
    matchedSignals: [], excludedSignals: [], excludedBy: null, contextOk: true, explanation: [],
  };

  for (const ex of rule.excludedPhrases ?? []) {
    if (includesPhrase(tokens, ex, nopts)) { result.excludedBy = ex; result.explanation.push(`EXCLUDED:${ex}`); return result; }
  }

  const modes = rule.modes ?? DEFAULT_MODES;
  const hits: Hit[] = [];
  for (const k of rule.keywords) { const h = bestHit(norm, tokens, k, false, modes, weights, nopts); if (h) hits.push(h); }
  for (const s of rule.synonyms ?? []) { const h = bestHit(norm, tokens, s, true, modes, weights, nopts); if (h) hits.push(h); }
  if (hits.length === 0) { result.explanation.push('NO_KEYWORD_MATCH'); return result; }

  hits.sort((a, b) => b.score - a.score);
  const best = hits[0]!;
  const distinct = new Set(hits.map((h) => h.keyword));
  let score = best.score + Math.min((distinct.size - 1) * weights.extraKeywordBonus, weights.extraKeywordBonusCap);
  result.matchType = best.mode;
  result.keywordSimilarity = Number(best.similarity.toFixed(3));
  result.matchedKeywords = [...distinct];
  result.explanation.push(`KEYWORD:${best.mode}:${best.keyword}`);

  const ctx = rule.contextMode ?? 'NONE';
  if (ctx !== 'NONE') {
    const before = tokens.slice(0, best.start);
    const after = tokens.slice(best.end);
    const okBefore = (rule.requireBefore ?? []).some((p) => includesPhrase(before, p, nopts));
    const okAfter = (rule.requireAfter ?? []).some((p) => includesPhrase(after, p, nopts));
    result.contextOk = ctx === 'BEFORE' ? okBefore : ctx === 'AFTER' ? okAfter : okBefore && okAfter;
    if (!result.contextOk) result.explanation.push(`CONTEXT_MISSING:${ctx}`);
  }

  let pos = 0;
  for (const s of rule.positiveSignals ?? []) if (includesPhrase(tokens, s.phrase, nopts)) { pos += s.weight; result.matchedSignals.push(s.phrase); result.explanation.push(`SIGNAL+:${s.phrase}:${s.weight}`); }
  let neg = 0;
  for (const s of rule.negativeSignals ?? []) if (includesPhrase(tokens, s.phrase, nopts)) { neg += s.weight; result.excludedSignals.push(s.phrase); result.explanation.push(`SIGNAL-:${s.phrase}:${s.weight}`); }
  score += Math.min(pos, weights.positiveCap) - Math.min(neg, weights.negativeCap);

  result.matchScore = Math.max(0, Math.min(100, Math.round(score)));
  result.matched = result.contextOk && result.matchScore >= (rule.threshold ?? weights.defaultThreshold);
  return result;
}

export function evaluateRules(text: string, rules: readonly KeywordRule[], weights: ScoringWeights = DEFAULT_WEIGHTS): MatchResult[] {
  return rules.map((r) => evaluateKeywordRule(text, r, weights)).filter((r) => r.matched).sort((a, b) => b.matchScore - a.matchScore);
}

/** SEMANTIC mode: embeddings come from an AI provider (injected). The engine only does the maths. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]!; }
  return na === 0 || nb === 0 ? 0 : dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export function semanticMatch(textVec: readonly number[], exemplars: readonly (readonly number[])[], opts: { threshold?: number; floor?: number } = {}): { matched: boolean; similarity: number; matchScore: number } {
  const floor = opts.floor ?? 0.5;
  const similarity = exemplars.reduce((m, e) => Math.max(m, cosineSimilarity(textVec, e)), 0);
  const matchScore = Math.max(0, Math.min(100, Math.round(((similarity - floor) / (1 - floor)) * 100)));
  return { matched: matchScore >= (opts.threshold ?? 60), similarity: Number(similarity.toFixed(4)), matchScore };
}
