import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { STATUS_LABEL, t, type Locale } from './i18n.ts';

type Sys = { connections: { id: string; status: string; displayPhoneNumber: string | null; lastEventAt: string | null; historySync: string; lastErrorCode: string | null }[]; workersAlive: number; outbox: { pending: number; oldestSeconds: number } };
type Audit = { id: number; action: string; entity: string; entityId: string | null; createdAt: string };

export function System({ locale }: { locale: Locale }) {
  const [sys, setSys] = useState<Sys | null>(null);
  const [audit, setAudit] = useState<Audit[]>([]);
  useEffect(() => { const load = () => { void api<Sys>('/api/v1/system/status').then((r) => r.ok && setSys(r.data)); }; load(); const id = setInterval(load, 15_000); void api<Audit[]>('/api/v1/audit?limit=50').then((r) => r.ok && setAudit(r.data)); return () => clearInterval(id); }, []);
  if (!sys) return <p className="hint">{t(locale, 'loading')}</p>;
  return (
    <>
      <section className="card"><h2>{t(locale, 'system')}</h2>
        <div className="kpis"><div className="kpi"><span className="hint">{t(locale, 'workers')}</span><strong className={sys.workersAlive > 0 ? 'ok' : 'bad'}>{sys.workersAlive}</strong></div>
          <div className="kpi"><span className="hint">{t(locale, 'lag')}</span><strong className={sys.outbox.oldestSeconds > 30 ? 'bad' : 'ok'}>{sys.outbox.oldestSeconds}</strong></div></div>
        <ul className="list">{sys.connections.map((c) => { const l = STATUS_LABEL[c.status] ?? { ar: c.status, en: c.status, tone: 'info' as const }; return <li key={c.id}><div className="row"><span className={`badge ${l.tone}`}>{l[locale]}</span><bdi dir="ltr">{c.displayPhoneNumber ?? c.id.slice(0, 8)}</bdi></div>
          <p className="hint">{c.lastEventAt ? new Date(c.lastEventAt).toLocaleString(locale) : '—'} · {c.historySync}{c.lastErrorCode ? ` · ${c.lastErrorCode}` : ''}</p></li>; })}</ul></section>
      <section className="card"><h3>{t(locale, 'audit')}</h3>
        <ul className="list">{audit.map((a) => <li key={a.id} className="row"><code dir="ltr">{a.action}</code><small className="hint">{new Date(a.createdAt).toLocaleString(locale)}</small></li>)}</ul></section>
    </>
  );
}
