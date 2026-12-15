import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { t, type Locale } from './i18n.ts';

type Rule = { id: string; kind: string; name: string; status: string; source: string; version: number; versionHash: string; testReport: { passRate: number } | null };
type Dry = { keyword: { matched: boolean; matchScore: number; explanation: string[] }; wouldAlert: boolean; actions: { type: string; allowed: boolean; requiresApproval: boolean }[] };
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

export function Rules({ locale, role }: { locale: Locale; role: string }) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [f, setF] = useState({ name: '', keywords: '', synonyms: '', excluded: '', threshold: 60, minAlert: 80, priority: 'HIGH', sample: '' });
  const [dry, setDry] = useState<Dry | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const refresh = () => api<Rule[]>('/api/v1/rules').then((r) => r.ok && setRules(r.data));
  useEffect(() => { void refresh(); }, []);

  const keywordRule = { keywords: lines(f.keywords), synonyms: lines(f.synonyms), excludedPhrases: lines(f.excluded), threshold: f.threshold };
  const definition = { all: [{ field: 'message.matchScore', op: 'gte', value: f.minAlert }, { field: 'contact.isBlocked', op: 'eq', value: false }], actions: [{ type: 'CREATE_LIVE_CARD' }, { type: 'SAVE_RESULT' }, { type: 'CREATE_ALERT', priority: f.priority }] };

  async function runDry() { setErr(null); const r = await api<Dry>('/api/v1/rules/dry-run', { method: 'POST', body: { keywordRule, definition, text: f.sample } }); if (r.ok) setDry(r.data); else { setDry(null); setErr(t(locale, 'failed')); } }
  async function save() { setErr(null); const r = await api('/api/v1/rules', { method: 'POST', body: { kind: 'KEYWORD', name: f.name, keywordRule, definition } }); if (r.ok) { setF({ ...f, name: '', keywords: '' }); void refresh(); } else setErr(t(locale, 'failed')); }
  async function activate(r: Rule) { const x = await api(`/api/v1/rules/${r.id}/activate`, { method: 'POST', body: { versionHash: r.versionHash } }); if (!x.ok) setErr(t(locale, 'failed')); void refresh(); }
  async function pause(r: Rule) { await api(`/api/v1/rules/${r.id}/pause`, { method: 'POST' }); void refresh(); }
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));

  return (
    <>
      <section className="card">
        <h2>{t(locale, 'rules')}</h2>
        <label>{t(locale, 'name')}<input value={f.name} onChange={(e) => set('name', e.target.value)} dir="auto" /></label>
        <label>{t(locale, 'keywords')}<textarea rows={3} value={f.keywords} onChange={(e) => set('keywords', e.target.value)} dir="auto" /></label>
        <label>{t(locale, 'synonyms')}<textarea rows={2} value={f.synonyms} onChange={(e) => set('synonyms', e.target.value)} dir="auto" /></label>
        <label>{t(locale, 'excluded')}<textarea rows={2} value={f.excluded} onChange={(e) => set('excluded', e.target.value)} dir="auto" /></label>
        <div className="grid3">
          <label>{t(locale, 'threshold')}<input type="number" min={40} max={100} value={f.threshold} onChange={(e) => set('threshold', Number(e.target.value))} /></label>
          <label>{t(locale, 'minAlert')}<input type="number" min={0} max={100} value={f.minAlert} onChange={(e) => set('minAlert', Number(e.target.value))} /></label>
          <label>{t(locale, 'priority')}<select value={f.priority} onChange={(e) => set('priority', e.target.value)}>{['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((p) => <option key={p}>{p}</option>)}</select></label>
        </div>
        <label>{t(locale, 'sample')}<input value={f.sample} onChange={(e) => set('sample', e.target.value)} dir="auto" /></label>
        <div className="row"><button className="ghost" onClick={runDry} disabled={!f.sample || lines(f.keywords).length === 0}>{t(locale, 'test')}</button>
          <button onClick={save} disabled={f.name.trim().length < 2 || lines(f.keywords).length === 0}>{t(locale, 'saveDraft')}</button></div>
        {err && <p role="alert" className="alert">{err}</p>}
        {dry && <div className="card"><strong className={dry.wouldAlert ? 'ok' : 'bad'}>{dry.wouldAlert ? t(locale, 'wouldAlert') : t(locale, 'wouldNot')}</strong>
          <p className="hint">{t(locale, 'score')}: {dry.keyword.matchScore} · {t(locale, 'why')}: <bdi>{dry.keyword.explanation.join(' | ')}</bdi></p>
          <ul className="list">{dry.actions.map((a) => <li key={a.type} className="row"><span>{a.type}</span><span className={`badge ${a.allowed ? 'ok' : 'bad'}`}>{a.requiresApproval ? '👤' : a.allowed ? '✓' : '✗'}</span></li>)}</ul></div>}
      </section>
      <section className="card"><ul className="list">{rules.length === 0 && <li className="hint">{t(locale, 'empty')}</li>}
        {rules.map((r) => <li key={r.id}><div className="row"><strong dir="auto">{r.name}</strong><span className={`badge ${r.status === 'ACTIVE' ? 'ok' : 'info'}`}>{r.status}</span></div>
          <p className="hint">{r.kind} · {r.source} · v{r.version}{r.testReport ? ` · ${t(locale, 'passRate')} ${(r.testReport.passRate * 100).toFixed(0)}%` : ''}</p>
          <div className="row">{r.status !== 'ACTIVE' && <button className="ghost" disabled={role !== 'ADMIN'} title={role !== 'ADMIN' ? t(locale, 'adminOnly') : ''} onClick={() => activate(r)}>{t(locale, 'activate')}</button>}
            {r.status === 'ACTIVE' && <button className="ghost" onClick={() => pause(r)}>{t(locale, 'pause')}</button>}</div></li>)}</ul></section>
    </>
  );
}
