import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { t, type Locale } from './i18n.ts';

type S = { timezone: string; locale: string; outboundEnabled: boolean; aiMode: 'OFF' | 'ON_MATCH'; retentionDays: number };
type Ep = { id: string; url: string; enabled: boolean };

export function Settings({ locale, role }: { locale: Locale; role: string }) {
  const [s, setS] = useState<S | null>(null);
  const [eps, setEps] = useState<Ep[]>([]);
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pw, setPw] = useState({ current: '', next: '' });
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const load = () => { void api<S>('/api/v1/settings').then((r) => r.ok && setS(r.data)); void api<Ep[]>('/api/v1/webhook-endpoints').then((r) => r.ok && setEps(r.data)); };
  useEffect(load, []);
  if (!s) return <p className="hint">{t(locale, 'loading')}</p>;
  const admin = role === 'ADMIN';
  async function save() { const r = await api('/api/v1/settings', { method: 'PATCH', body: { timezone: s!.timezone, retentionDays: s!.retentionDays, ...(admin ? { outboundEnabled: s!.outboundEnabled, aiMode: s!.aiMode } : {}) } }); setMsg(r.ok ? '✓' : t(locale, 'failed')); }
  async function add() { const r = await api<{ secret?: string }>('/api/v1/webhook-endpoints', { method: 'POST', body: { url } }); if (r.ok) { setSecret(r.data.secret ?? null); setUrl(''); load(); } else setMsg(t(locale, 'failed')); }
  async function changePw() { const r = await api('/api/v1/auth/change-password', { method: 'POST', body: pw }); setPwMsg(r.ok ? t(locale, 'done') : t(locale, 'failed')); if (r.ok) setPw({ current: '', next: '' }); }
  return (
    <>
      <section className="card">
        <h2>{t(locale, 'settings')}</h2>
        <label className="inline"><input type="checkbox" checked={s.outboundEnabled} disabled={!admin} onChange={(e) => setS({ ...s, outboundEnabled: e.target.checked })} />{t(locale, 'outboundEnabled')}</label>
        <label>{t(locale, 'aiMode')}<select value={s.aiMode} disabled={!admin} onChange={(e) => setS({ ...s, aiMode: e.target.value as S['aiMode'] })}><option value="OFF">OFF</option><option value="ON_MATCH">ON_MATCH</option></select></label>
        <label>{t(locale, 'timezone')}<input value={s.timezone} onChange={(e) => setS({ ...s, timezone: e.target.value })} dir="ltr" /></label>
        <label>{t(locale, 'retention')}<input type="number" min={7} max={3650} value={s.retentionDays} onChange={(e) => setS({ ...s, retentionDays: Number(e.target.value) })} /></label>
        <button onClick={save}>{t(locale, 'save')}</button>{msg && <p role="status" className="hint">{msg}</p>}
      </section>
      <section className="card">
        <h3>{t(locale, 'endpoints')}</h3>
        <div className="row"><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/hooks/nabd" dir="ltr" /><button onClick={add} disabled={!url.startsWith('https://')}>{t(locale, 'add')}</button></div>
        {secret && <p className="alert">{t(locale, 'secretOnce')} <code dir="ltr">{secret}</code></p>}
        <ul className="list">{eps.map((e) => <li key={e.id} className="row"><bdi dir="ltr">{e.url}</bdi><button className="ghost" onClick={async () => { await api(`/api/v1/webhook-endpoints/${e.id}`, { method: 'DELETE' }); load(); }}>✕</button></li>)}</ul>
      </section>
      <section className="card">
        <h3>{t(locale, 'changePw')}</h3>
        <label>{t(locale, 'currentPw')}<input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} dir="ltr" /></label>
        <label>{t(locale, 'newPw')}<input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} dir="ltr" /></label>
        <button onClick={changePw} disabled={pw.next.length < 12 || !pw.current}>{t(locale, 'save')}</button>{pwMsg && <p role="status" className="hint">{pwMsg}</p>}
      </section>
    </>
  );
}
