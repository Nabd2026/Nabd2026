// npm run eval : prints per-intent precision/recall and every failure. Exit code 1 when the gate (≥ 0.9 per intent, no unexpected failure) is missed.
import { readFileSync } from 'node:fs';
import { evaluateGolden } from '../src/index.ts';

const g = JSON.parse(readFileSync(new URL('./golden-ar.json', import.meta.url), 'utf8'));
const r = evaluateGolden(g.rules, g.cases);
console.log(`cases=${r.cases} gated=${r.gated}  micro P=${r.micro.precision.toFixed(3)} R=${r.micro.recall.toFixed(3)} F1=${r.micro.f1.toFixed(3)}`);
for (const s of r.rules) console.log(`${s.ruleId.padEnd(20)} P=${s.precision.toFixed(2)} R=${s.recall.toFixed(2)} F1=${s.f1.toFixed(2)}  (tp ${s.tp} fp ${s.fp} fn ${s.fn})`);
for (const f of r.failures) console.log(`${f.knownLimit ? 'KNOWN ' : 'FAIL  '} [${f.tag}] ${f.text}  expected=${f.expected.join(',') || '-'} got=${f.got.join(',') || '-'}${f.knownLimit ? `  // ${f.knownLimit}` : ''}`);
process.exit(r.rules.every((s) => s.precision >= 0.9 && s.recall >= 0.9) && !r.failures.some((f) => !f.knownLimit) ? 0 : 1);
