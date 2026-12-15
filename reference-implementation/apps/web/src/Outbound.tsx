import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { reason, t, type Locale } from './i18n.ts';

type Item = { id: string; status: string; origin: string; kind: string; contentSha256: string; lastErrorCode: string | null; createdAt: string; content: { kind: string; text?: string; name?: string } };

export function Outbound({ locale, role }: { locale: Locale; role: string }) {
  const [status, setStatus] = useState('PENDING_APPROVAL');
  const [items, setItems] = useState<Item[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const refresh = () => api<Item[]>(`/api/v1/outbound?status=${status}`).then((r) => r.ok && setItems(r.data));
  useEffect(() => { void refresh(); }, [status]);
  // The approver confirms the EXACT content they are looking at: the hash shown with it is sent back and re-verified server-side.
  async function approve(i: Item) { const r = await api(`/api/v1/outbound/${i.id}/approve`, { method: 'POST', body: { contentSha256Seen: i.contentSha256 } }); setMsg(r.ok ? null : t(locale, 'stale')); void refresh(); }
  async function cancel(i: Item) { await api(`/api/v1/outbound/${i.id}/cancel`, { method: 'POST' }); void refresh(); }
  return (
    <section className="card">
      <div className="row"><h2>{t(locale, 'outbound')}</h2>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>{['PENDING_APPROVAL', 'APPROVED', 'QUEUED', 'SENT', 'FAILED', 'CANCELLED'].map((s) => <option key={s}>{s}</option>)}</select></div>
      {msg && <p role="alert" className="alert">{msg}</p>}
      <ul className="list">{items.length === 0 && <li className="hint">{t(locale, 'empty')}</li>}
        {items.map((i) => <li key={i.id}><div className="row"><span className="badge">{i.origin}</span><small className="hint" dir="ltr">#{i.contentSha256.slice(0, 8)}</small></div>
          <p dir="auto">{i.content.kind === 'FREE_FORM' ? i.content.text : `📄 ${i.content.name}`}</p>
          {i.lastErrorCode && <p className="alert">{reason(locale, i.lastErrorCode)}</p>}
          {i.status === 'PENDING_APPROVAL' && <div className="row"><button disabled={role !== 'ADMIN'} onClick={() => approve(i)}>{t(locale, 'approve')}</button><button className="ghost" onClick={() => cancel(i)}>{t(locale, 'cancel')}</button></div>}</li>)}</ul>
    </section>
  );
}
