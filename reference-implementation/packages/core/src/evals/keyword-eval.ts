import { evaluateKeywordRule, type KeywordRule } from '../engine/keyword.ts';

/** `expected` = ALL rule ids that should fire (messages can carry several intents). `knownLimit` = a documented weakness: tracked, never gated. */
export type GoldenCase = { text: string; expected: string[]; tag: string; knownLimit?: string };
export type RuleScore = { ruleId: string; tp: number; fp: number; fn: number; precision: number; recall: number; f1: number };
export type EvalFailure = { text: string; tag: string; expected: string[]; got: string[]; knownLimit: string | null };
export type EvalReport = { cases: number; gated: number; rules: RuleScore[]; micro: { precision: number; recall: number; f1: number }; failures: EvalFailure[] };

const ratio = (a: number, b: number): number => (b === 0 ? 1 : a / b);
const f1 = (p: number, r: number): number => (p + r === 0 ? 0 : (2 * p * r) / (p + r));

/** Deterministic regression harness for the keyword engine (the AI classifier needs the live Evals of Phase 8). */
export function evaluateGolden(rules: readonly KeywordRule[], cases: readonly GoldenCase[]): EvalReport {
  const st = new Map(rules.map((r) => [r.id, { tp: 0, fp: 0, fn: 0 }]));
  const failures: EvalFailure[] = [];
  let gated = 0;
  for (const c of cases) {
    const got = rules.filter((r) => evaluateKeywordRule(c.text, r).matched).map((r) => r.id);
    if (rules.some((r) => got.includes(r.id) !== c.expected.includes(r.id))) failures.push({ text: c.text, tag: c.tag, expected: c.expected, got, knownLimit: c.knownLimit ?? null });
    if (c.knownLimit) continue;
    gated++;
    for (const r of rules) {
      const p = got.includes(r.id), e = c.expected.includes(r.id), s = st.get(r.id)!;
      if (p && e) s.tp++; else if (p) s.fp++; else if (e) s.fn++;
    }
  }
  const scores = rules.map((r): RuleScore => { const s = st.get(r.id)!; const precision = ratio(s.tp, s.tp + s.fp), recall = ratio(s.tp, s.tp + s.fn); return { ruleId: r.id, ...s, precision, recall, f1: f1(precision, recall) }; });
  const sum = (k: 'tp' | 'fp' | 'fn') => scores.reduce((a, s) => a + s[k], 0);
  const precision = ratio(sum('tp'), sum('tp') + sum('fp')), recall = ratio(sum('tp'), sum('tp') + sum('fn'));
  return { cases: cases.length, gated, rules: scores, micro: { precision, recall, f1: f1(precision, recall) }, failures };
}
