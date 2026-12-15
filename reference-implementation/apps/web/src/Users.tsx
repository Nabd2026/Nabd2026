import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { t, type Locale } from './i18n.ts';

type Role = 'ADMIN' | 'OPERATOR' | 'VIEWER';
type U = { id: string; email: string; role: Role; isActive: boolean; lastLoginAt: string | null };
type Act = { ok?: boolean; error?: string; temporaryPassword?: string };

export function Users({ locale }: { locale: Locale }) {
  const [users, setUsers] = useState<U[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('OPERATOR');
  const [pw, setPw] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api<U[]>('/api/v1/users').then((r) => r.ok && setUsers(r.data));
  useEffect(() => { void load(); }, []);

  async function create() { setErr(null); const r = await api<Act & { temporaryPassword?: string }>('/api/v1/users', { method: 'POST', body: { email, role } }); if (r.ok) { setPw(r.data.temporaryPassword ?? null); setEmail(''); void load(); } else setErr(r.data.error ?? t(locale, 'failed')); }
  async function act(u: U, what: 'deactivate' | 'reset-password') { setErr(null); setPw(null); const r = await api<Act>(`/api/v1/users/${u.id}/${what}`, { method: 'POST' }); if (r.ok) setPw(r.data.temporaryPassword ?? null); else setErr(r.data.error ?? t(locale, 'failed')); void load(); }
  async function changeRole(u: U, next: Role) { setErr(null); const r = await api<Act>(`/api/v1/users/${u.id}/role`, { method: 'POST', body: { role: next } }); if (!r.ok) setErr(r.data.error ?? t(locale, 'failed')); void load(); }

  return (
    <section className="card">
      <h2>{t(locale, 'users')}</h2>
      <div className="grid3">
        <label>{t(locale, 'email')}<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" /></label>
        <label>{t(locale, 'role')}<select value={role} onChange={(e) => setRole(e.target.value as Role)}>{(['ADMIN', 'OPERATOR', 'VIEWER'] as const).map((r) => <option key={r}>{r}</option>)}</select></label>
        <button onClick={create} disabled={!email.includes('@')}>{t(locale, 'create')}</button>
      </div>
      {pw && <p className="alert">{t(locale, 'tempPw')} <code dir="ltr">{pw}</code></p>}
      {err && <p role="alert" className="alert">{err}</p>}
      <ul className="list">{users.map((u) => (
        <li key={u.id}>
          <div className="row"><bdi dir="ltr">{u.email}</bdi><span className={`badge ${u.isActive ? 'ok' : 'bad'}`}>{u.isActive ? u.role : t(locale, 'inactive')}</span></div>
          {u.isActive && <div className="row">
            <select value={u.role} onChange={(e) => changeRole(u, e.target.value as Role)}>{(['ADMIN', 'OPERATOR', 'VIEWER'] as const).map((r) => <option key={r}>{r}</option>)}</select>
            <button className="ghost" onClick={() => act(u, 'reset-password')}>{t(locale, 'resetPw')}</button>
            <button className="ghost" onClick={() => act(u, 'deactivate')}>{t(locale, 'deactivate')}</button>
          </div>}
        </li>))}</ul>
    </section>
  );
}
