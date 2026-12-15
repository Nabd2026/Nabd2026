import { useEffect, useState, type FormEvent } from 'react';
import { ConnectWhatsApp } from './ConnectWhatsApp.tsx';
import { Conversations } from './Conversations.tsx';
import { LiveFeed } from './LiveFeed.tsx';
import { Outbound } from './Outbound.tsx';
import { Overview } from './Overview.tsx';
import { Radar } from './Radar.tsx';
import { Rules } from './Rules.tsx';
import { Settings } from './Settings.tsx';
import { System } from './System.tsx';
import { Users } from './Users.tsx';
import { api } from './api.ts';
import { dir, t, type Key, type Locale } from './i18n.ts';

const TABS = ['overview', 'live', 'conversations', 'rules', 'radar', 'outbound', 'connections', 'settings', 'users', 'system'] as const satisfies readonly Key[];
type Tab = (typeof TABS)[number];

export function App() {
  const [locale, setLocale] = useState<Locale>('ar');
  const [role, setRole] = useState<string | null | undefined>(undefined); // undefined = still checking, null = signed out
  const [tab, setTab] = useState<Tab>('overview');
  const [err, setErr] = useState(false);
  useEffect(() => { document.documentElement.lang = locale; document.documentElement.dir = dir(locale); }, [locale]);
  useEffect(() => { void api<{ role: string }>('/api/v1/auth/me').then((r) => setRole(r.ok ? r.data.role : null)); }, []);

  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const r = await api<{ role: string }>('/api/v1/auth/login', { method: 'POST', body: { email: f.get('email'), password: f.get('password') } });
    setErr(!r.ok); setRole(r.ok ? r.data.role : null);
  }
  if (role === undefined) return null;
  return (
    <main>
      <header className="bar">
        <h1>{t(locale, 'app')}</h1>
        <button className="ghost" onClick={() => setLocale(locale === 'ar' ? 'en' : 'ar')}>{locale === 'ar' ? 'EN' : 'ع'}</button>
        {role && <button className="ghost" onClick={async () => { await api('/api/v1/auth/logout', { method: 'POST' }); setRole(null); }}>{t(locale, 'logout')}</button>}
      </header>
      {!role ? (
        <form className="card" onSubmit={login}>
          <h2>{t(locale, 'login')}</h2>
          <label>{t(locale, 'email')}<input name="email" type="email" autoComplete="username" required dir="ltr" /></label>
          <label>{t(locale, 'password')}<input name="password" type="password" autoComplete="current-password" required dir="ltr" /></label>
          {err && <p role="alert" className="alert">{t(locale, 'invalid')}</p>}
          <button type="submit">{t(locale, 'login')}</button>
        </form>
      ) : (
        <>
          <nav className="tabs" aria-label="sections">{TABS.filter((k) => k !== 'users' || role === 'ADMIN').map((k) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t(locale, k)}</button>)}</nav>
          {tab === 'overview' && <Overview locale={locale} role={role} />}
          {tab === 'live' && <LiveFeed locale={locale} />}
          {tab === 'conversations' && <Conversations locale={locale} />}
          {tab === 'rules' && <Rules locale={locale} role={role} />}
          {tab === 'radar' && <Radar locale={locale} />}
          {tab === 'outbound' && <Outbound locale={locale} role={role} />}
          {tab === 'connections' && <ConnectWhatsApp locale={locale} />}
          {tab === 'settings' && <Settings locale={locale} role={role} />}
          {tab === 'users' && <Users locale={locale} />}
          {tab === 'system' && <System locale={locale} />}
        </>
      )}
    </main>
  );
}
