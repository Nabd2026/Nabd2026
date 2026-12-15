import { useState } from 'react';
import { api } from './api.ts';
import { t, type Locale } from './i18n.ts';

type Draft = { intent: string; description: string; keywords: string[]; synonyms: string[]; matchThreshold: number; suggestedPriority: string; testCases: { text: string; shouldMatch: boolean }[] };
type Result = { draft: Draft; report: { passRate: number; results: { text: string; expected: boolean; actual: boolean; pass: boolean }[] }; injectionSignals: string[] };

export function Radar({ locale }: { locale: Locale }) {
  const [description, setDescription] = useState('');
  const [examples, setExamples] = useState('');
  const [res, setRes] = useState<Result | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function ask() {
    setBusy(true); setMsg(null); setRes(null);
    const r = await api<Result & { error?: string }>('/api/v1/radar/draft', { method: 'POST', body: { description, examples: examples.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 10) } });
    setBusy(false);
    if (r.ok) setRes(r.data); else setMsg(r.status === 503 ? t(locale, 'noAi') : t(locale, 'failed'));
  }
  async function save() { if (!res) return; const r = await api('/api/v1/radar', { method: 'POST', body: { name: res.draft.intent, draft: res.draft } }); setMsg(r.ok ? t(locale, 'saveTesting') + ' ✓' : t(locale, 'failed')); }

  return (
    <section className="card">
      <h2>{t(locale, 'radar')}</h2>
      <p className="hint">{t(locale, 'radarHint')}</p>
      <label>{t(locale, 'description')}<textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} dir="auto" /></label>
      <label>{t(locale, 'examples')}<textarea rows={4} value={examples} onChange={(e) => setExamples(e.target.value)} dir="auto" /></label>
      <button onClick={ask} disabled={busy || description.trim().length < 5}>{busy ? t(locale, 'loading') : t(locale, 'draft')}</button>
      {msg && <p role="status" className="hint">{msg}</p>}
      {res && <>
        {res.injectionSignals.length > 0 && <p className="alert">{t(locale, 'injection')}</p>}
        <div className="card"><strong>{res.draft.intent}</strong> · {res.draft.suggestedPriority} · {t(locale, 'threshold')} {res.draft.matchThreshold}
          <p dir="auto">{res.draft.keywords.join(' · ')}</p><p className="hint" dir="auto">{res.draft.synonyms.join(' · ')}</p>
          <p>{t(locale, 'passRate')}: <strong>{(res.report.passRate * 100).toFixed(0)}%</strong></p>
          <ul className="list">{res.report.results.map((c, i) => <li key={i} className="row"><span dir="auto">{c.text}</span><span className={`badge ${c.pass ? 'ok' : 'bad'}`}>{c.expected ? '＋' : '－'} {c.pass ? '✓' : '✗'}</span></li>)}</ul></div>
        <button onClick={save}>{t(locale, 'saveTesting')}</button>
      </>}
    </section>
  );
}
