import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { STATUS_LABEL, t, type Locale } from './i18n.ts';

type Data = {
  summary: { messages: { inbound: number; historical: number }; cards: { total: number; open: number; byPriority: Record<string, number> }; topIntents: { intent: string; count: number }[]; hourly: number[]; responseMinutes: { p50: number | null } };
  connections: Record<string, number>; timeZone: string; truncated: boolean;
};

export function Overview({ locale, role }: { locale: Locale; role: string }) {
  const [days, setDays] = useState(7);
  const [d, setD] = useState<Data | null>(null);
  useEffect(() => { setD(null); void api<Data>(`/api/v1/overview?days=${days}`).then((r) => r.ok && setD(r.data)); }, [days]);
  if (!d) return <p className="hint">{t(locale, 'loading')}</p>;
  const s = d.summary;
  const max = Math.max(1, ...s.hourly);
  const hot = (s.cards.byPriority['HIGH'] ?? 0) + (s.cards.byPriority['CRITICAL'] ?? 0);
  const kpi: [string, string | number][] = [[t(locale, 'inbound'), s.messages.inbound], [t(locale, 'cards'), s.cards.total], [t(locale, 'openCards'), s.cards.open], [t(locale, 'hot'), hot], [t(locale, 'p50'), s.responseMinutes.p50 ?? '—']];
  return (
    <>
      <section className="card">
        <div className="row"><h2>{t(locale, 'overview')}</h2>
          <label className="inline">{t(locale, 'days')}<select value={days} onChange={(e) => setDays(Number(e.target.value))}>{[1, 7, 14, 30].map((n) => <option key={n} value={n}>{n}</option>)}</select></label></div>
        <div className="kpis">{kpi.map(([k, v]) => <div key={k} className="kpi"><span className="hint">{k}</span><strong>{v}</strong></div>)}</div>
        {role === 'ADMIN' && <div className="row"><a className="btn" href={`/api/v1/export/cards.csv?days=${days}`}>{t(locale, 'exportCards')}</a><a className="btn" href={`/api/v1/export/messages.csv?days=${days}`}>{t(locale, 'exportMessages')}</a></div>}
        <p className="hint">{t(locale, 'historyNote')} ({s.messages.historical}) · {d.timeZone}{d.truncated ? ' · ⚠ truncated' : ''}</p>
      </section>
      <section className="card"><h3>{t(locale, 'hourly')}</h3>
        <div className="bars" dir="ltr">{s.hourly.map((n, h) => <div key={h} className="bar" style={{ blockSize: `${(n / max) * 100}%` }} title={`${h}:00 — ${n}`} />)}</div></section>
      <section className="card"><h3>{t(locale, 'topIntents')}</h3>
        <ul className="list">{s.topIntents.map((i) => <li key={i.intent} className="row"><bdi>{i.intent}</bdi><span className="badge">{i.count}</span></li>)}</ul></section>
      <section className="card"><h3>{t(locale, 'connections')}</h3>
        <ul className="list">{Object.entries(d.connections).map(([k, n]) => { const l = STATUS_LABEL[k] ?? { ar: k, en: k, tone: 'info' as const }; return <li key={k} className="row"><span className={`badge ${l.tone}`}>{l[locale]}</span><strong>{n}</strong></li>; })}</ul></section>
    </>
  );
}
