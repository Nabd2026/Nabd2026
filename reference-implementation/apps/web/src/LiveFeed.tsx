import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { t, type Locale } from './i18n.ts';

type Card = { id: string; seq: number; priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'; intent: string | null; status: string; createdAt: string; text: string; contact: { masked: string; name?: string | null } };

export function LiveFeed({ locale }: { locale: Locale }) {
  const [cards, setCards] = useState<Card[]>([]);
  useEffect(() => {
    void api<Card[]>('/api/v1/live-cards').then((r) => r.ok && setCards(r.data));
    const es = new EventSource('/api/v1/stream'); // cookie auth; the browser resumes with Last-Event-ID automatically
    es.addEventListener('card', (e) => {
      const c = JSON.parse((e as MessageEvent<string>).data) as Card;
      setCards((prev) => (prev.some((x) => x.id === c.id) ? prev : [c, ...prev].slice(0, 200)));
    });
    return () => es.close();
  }, []);
  const handle = async (id: string) => { await api(`/api/v1/live-cards/${id}/handle`, { method: 'POST' }); setCards((p) => p.map((c) => (c.id === id ? { ...c, status: 'HANDLED' } : c))); };
  return (
    <section className="card">
      <h2>{t(locale, 'live')}</h2>
      {cards.length === 0 && <p className="hint">{t(locale, 'empty')}</p>}
      <ul className="list">
        {cards.map((c) => (
          <li key={c.id} className={`prio ${c.priority.toLowerCase()}`}>
            <div className="row"><strong><bdi>{c.contact.name ?? c.contact.masked}</bdi></strong><span className="badge">{c.intent ?? '—'}</span></div>
            <p dir="auto">{c.text}</p>
            {c.status !== 'HANDLED' && <button className="ghost" onClick={() => handle(c.id)}>{t(locale, 'handle')}</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}
