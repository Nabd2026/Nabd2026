import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { STATUS_LABEL, t, type Locale } from './i18n.ts';

// Mirrors @nabd/core ES_TRUSTED_ORIGINS (the browser bundle must not import Node-only modules). The server re-validates everything.
const TRUSTED = ['https://www.facebook.com', 'https://web.facebook.com', 'https://business.facebook.com'];
type Launch = { appId: string; configId: string; graphVersion: string; extras: Record<string, unknown> };
type Conn = { id: string; status: string; display_phone_number: string | null; display_name: string | null; last_error_code: string | null };
declare global { interface Window { FB?: { init(o: object): void; login(cb: (r: { authResponse?: { code?: string } }) => void, o: object): void }; fbAsyncInit?: () => void } }

function loadSdk(appId: string, version: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.FB) { window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version }); return resolve(); }
    window.fbAsyncInit = () => { window.FB?.init({ appId, autoLogAppEvents: true, xfbml: false, version }); resolve(); };
    const s = document.createElement('script');
    s.src = 'https://connect.facebook.net/en_US/sdk.js'; s.async = true; s.defer = true; s.crossOrigin = 'anonymous'; s.onerror = () => reject(new Error('sdk'));
    document.body.appendChild(s);
  });
}

export function ConnectWhatsApp({ locale }: { locale: Locale }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [conns, setConns] = useState<Conn[]>([]);
  async function syncTpl(id: string) { const r = await api<{ fetched?: number }>(`/api/v1/whatsapp/connections/${id}/templates/sync`, { method: 'POST' }); setMsg(r.ok ? `${t(locale, 'synced')}: ${r.data.fetched ?? 0}` : t(locale, 'failed')); }
  const refresh = () => api<Conn[]>('/api/v1/whatsapp/connections').then((r) => r.ok && setConns(r.data));
  useEffect(() => { void refresh(); }, []);

  async function start() {
    setBusy(true); setMsg(null);
    try {
      const created = await api<{ attemptId?: string; launch?: Launch; messageAr?: string; error?: string }>('/api/v1/whatsapp/connections', { method: 'POST', body: { accountType: 'WHATSAPP_BUSINESS_APP_COEXISTENCE' } });
      if (!created.ok || !created.data.launch) { setMsg(created.data.error === 'META_NOT_CONFIGURED' ? t(locale, 'metaNotConfigured') : (created.data.messageAr ?? t(locale, 'failed'))); return; }
      const { launch, attemptId } = created.data;
      await loadSdk(launch.appId, launch.graphVersion);

      // The popup reports the outcome through postMessage; the code arrives through the FB.login callback. Collect both.
      let resolveEvent: (raw: string | null) => void = () => undefined;
      const eventPromise = new Promise<string | null>((r) => { resolveEvent = r; setTimeout(() => r(null), 120_000); });
      const onMessage = (e: MessageEvent) => {
        if (!TRUSTED.includes(e.origin)) return; // ignore everything not from Meta
        const raw = typeof e.data === 'string' ? e.data : JSON.stringify(e.data);
        if (raw.includes('WA_EMBEDDED_SIGNUP')) resolveEvent(raw);
      };
      window.addEventListener('message', onMessage);
      const code = await new Promise<string | null>((resolve) => {
        window.FB?.login((r) => resolve(r.authResponse?.code ?? null), {
          config_id: launch.configId, response_type: 'code', override_default_response_type: true, extras: launch.extras, // v5: coexistence on by default
        });
      });
      const signupEvent = await Promise.race([eventPromise, new Promise<null>((r) => setTimeout(() => r(null), 5000))]);
      window.removeEventListener('message', onMessage);

      const done = await api<{ ok: boolean; reason?: string; messageAr?: string }>('/api/v1/whatsapp/embedded-signup/complete', { method: 'POST', body: { attemptId, code, signupEvent } });
      setMsg(done.data.ok ? null : (done.data.messageAr ?? done.data.reason ?? t(locale, 'failed')));
    } catch { setMsg(t(locale, 'failed')); } finally { setBusy(false); void refresh(); }
  }

  return (
    <section className="card">
      <h2>{t(locale, 'connections')}</h2>
      <p className="hint">{t(locale, 'qrHint')}</p>
      <button disabled={busy} onClick={start}>{busy ? t(locale, 'connecting') : t(locale, 'connect')}</button>
      {msg && <p role="alert" className="alert">{msg}</p>}
      <ul className="list">
        {conns.map((c) => {
          const s = STATUS_LABEL[c.status] ?? { ar: c.status, en: c.status, tone: 'info' as const };
          return <li key={c.id}><span className={`badge ${s.tone}`}>{s[locale]}</span> <bdi>{c.display_phone_number ?? c.display_name ?? c.id.slice(0, 8)}</bdi>{['ACTIVE', 'VERIFYING', 'DEGRADED'].includes(c.status) && <button className="ghost" onClick={() => syncTpl(c.id)}>{t(locale, 'syncTpl')}</button>}</li>;
        })}
      </ul>
    </section>
  );
}
