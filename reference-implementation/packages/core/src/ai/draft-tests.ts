import { evaluateKeywordRule, type KeywordRule } from '../engine/keyword.ts';

export type TestOutcome = { text: string; expected: boolean; actual: boolean; pass: boolean; score: number };
export type TestReport = { results: TestOutcome[]; passRate: number; positives: number; negatives: number };

/** Runs a rule against its test cases (positive AND negative) so a human can review explainable results before activation. */
export function runKeywordTests(rule: KeywordRule, cases: readonly { text: string; shouldMatch: boolean }[]): TestReport {
  const results = cases.map((c) => {
    const r = evaluateKeywordRule(c.text, rule);
    return { text: c.text, expected: c.shouldMatch, actual: r.matched, pass: r.matched === c.shouldMatch, score: r.matchScore };
  });
  const passed = results.filter((r) => r.pass).length;
  return {
    results, passRate: results.length === 0 ? 0 : passed / results.length,
    positives: cases.filter((c) => c.shouldMatch).length, negatives: cases.filter((c) => !c.shouldMatch).length,
  };
}

export type RadarGateInput = {
  status: 'DRAFT' | 'TESTING' | 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | 'ERROR';
  report: TestReport;
  approval: { approverKind: 'HUMAN' | 'AI' | 'SYSTEM'; approverUserId: string | null; approvedVersionHash: string | null } | null;
  currentVersionHash: string;
  actorCanActivate: boolean;
  minPassRate?: number;
};

/** A radar can ONLY be activated by an authorized human, after passing tests, on the exact version they approved. */
export function radarActivationGate(i: RadarGateInput): { ok: true } | { ok: false; reasons: string[] } {
  const reasons: string[] = [];
  if (i.status !== 'TESTING') reasons.push('STATUS_NOT_TESTING');
  if (!i.actorCanActivate) reasons.push('ACTOR_NOT_AUTHORIZED');
  if (i.report.positives < 2 || i.report.negatives < 2) reasons.push('NEEDS_2_POSITIVE_AND_2_NEGATIVE_CASES');
  if (i.report.passRate < (i.minPassRate ?? 0.8)) reasons.push('TEST_PASS_RATE_TOO_LOW');
  if (!i.approval || i.approval.approverKind !== 'HUMAN' || !i.approval.approverUserId) reasons.push('HUMAN_APPROVAL_REQUIRED');
  else if (i.approval.approvedVersionHash !== i.currentVersionHash) reasons.push('EDITED_AFTER_APPROVAL');
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}
