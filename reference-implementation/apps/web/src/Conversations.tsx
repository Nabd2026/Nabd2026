import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { reason, t, type Locale } from './i18n.ts';

type Conv = { id: string; connectionId: string; lastText: string | null; unread: number; contact: { masked: string; name?: string | null }; serviceWindow: { open: boolean; closesAt: string | null } };
type Msg = { id: string; direction: 'INBOUND' | 'OUTBOUND'; origin: string; text: string | null; at: string; historical: boolean; delivery: string | null };
type Tpl = { name: string; language: string; status: string; category: string | null; bodyParamCount: number };
type Sent = { ok?: boolean; status?: string; preview?: { allowed: boolean; reasons: string[] } | null; errors?: string[] };

export function Conversations({ locale }: { locale: Locale }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<Conv[]>([]);
  const [sel, setSel] = useState<Conv | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [draft, setDraft] = useState('');
  const [tpls, setTpls] = useState<Tpl[]>([]);
  const [tplKey, setTplKey] = useState('');
  const [params, setParams] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { const id = setTimeout(() => { void api<Conv[]>(`/api/v1/conversations?limit=50${q ? `&q=${encodeURIComponent(q)}` : ''}`).then((r) => r.ok && setList(r.data)); }, 250); return () => clearTimeout(id); }, [q]);
  const open = (c: Conv) => {
    setSel(c); setNote(null); setTplKey(''); setParams([]);
    void api<Msg[]>(`/api/v1/conversations/${c.id}/messages`).then((r) => r.ok && setMsgs(r.data.slice().reverse()));
    // Outside the 24h window only an APPROVED template may be sent: load the registry synced from Meta.
    if (!c.serviceWindow.open) void api<Tpl[]>(`/api/v1/templates?connectionId=${c.connectionId}`).then((r) => r.ok && setTpls(r.data.filter((x) => x.status === 'APPROVED')));
  };
  const tpl = tpls.find((x) => `${x.name}|${x.language}` === tplKey);

  async function send(content: unknown) {
    if (!sel) return;
    const r = await api<Sent>('/api/v1/outbound', { method: 'POST', body: { conversationId: sel.id, content } });
    if (!r.ok) { setNote(r.data.errors?.join(', ') ?? t(locale, 'failed')); return; }
    const reasons = r.data.preview?.reasons ?? [];
    setNote(reasons.length ? `${t(locale, 'blocked')} ${reasons.map((c) => reason(locale, c)).join('، ')}` : t(locale, 'queued'));
    if (!reasons.length) setDraft('');
  }
  const closed = sel ? !sel.serviceWindow.open : false;
  return (
    <div className="split">
      <section className="card">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t(locale, 'search')} dir="auto" />
        <ul className="list">{list.length === 0 && <li className="hint">{t(locale, 'empty')}</li>}
          {list.map((c) => <li key={c.id} className={sel?.id === c.id ? 'sel' : ''} onClick={() => open(c)}>
            <div className="row"><strong><bdi>{c.contact.name ?? c.contact.masked}</bdi></strong>{c.unread > 0 && <span className="badge warn">{c.unread}</span>}</div>
            <p className="hint clip" dir="auto">{c.lastText ?? '—'}</p></li>)}</ul>
      </section>
      <section className="card">
        {!sel ? <p className="hint">{t(locale, 'pick')}</p> : <>
          <div className="row"><strong><bdi>{sel.contact.name ?? sel.contact.masked}</bdi></strong>
            <span className={`badge ${closed ? 'bad' : 'ok'}`}>{t(locale, 'window')}: {closed ? t(locale, 'winClosed') : t(locale, 'winOpen')}</span></div>
          <ul className="thread">{msgs.map((m) => <li key={m.id} className={`msg ${m.direction === 'INBOUND' ? 'in' : 'out'}${m.historical ? ' old' : ''}`}><p dir="auto">{m.text ?? `[${m.origin}]`}</p><small className="hint">{new Date(m.at).toLocaleString(locale)}{m.delivery ? ` · ${m.delivery}` : ''}</small></li>)}</ul>
          {!closed ? <>
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t(locale, 'compose')} dir="auto" rows={3} />
            <button onClick={() => send({ kind: 'FREE_FORM', text: draft })} disabled={!draft.trim()}>{t(locale, 'send')}</button>
          </> : <>
            <label>{t(locale, 'useTemplate')}
              <select value={tplKey} onChange={(e) => { setTplKey(e.target.value); setParams(Array(tpls.find((x) => `${x.name}|${x.language}` === e.target.value)?.bodyParamCount ?? 0).fill('')); }}>
                <option value="">—</option>{tpls.map((x) => <option key={`${x.name}|${x.language}`} value={`${x.name}|${x.language}`}>{x.name} · {x.language}</option>)}</select></label>
            {tpls.length === 0 && <p className="hint">{t(locale, 'noTemplates')}</p>}
            {tpl && params.map((v, i) => <label key={i}>{t(locale, 'tplParams')} {`{{${i + 1}}}`}<input value={v} onChange={(e) => setParams(params.map((p, j) => (j === i ? e.target.value : p)))} dir="auto" /></label>)}
            <button onClick={() => tpl && send({ kind: 'TEMPLATE', name: tpl.name, language: tpl.language, bodyParams: params })} disabled={!tpl || params.some((p) => !p.trim())}>{t(locale, 'send')}</button>
          </>}
          {note && <p role="status" className="hint">{note}</p>}
        </>}
      </section>
    </div>
  );
}
