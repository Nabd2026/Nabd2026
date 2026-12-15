import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { STATUS_LABEL, t, type Locale } from './i18n.ts';

type Conn = {
  id: string;
  account_type: string;
  status: string;
  display_phone_number: string | null;
  display_name: string | null;
  last_error_code: string | null;
};
type QrState = { status: string; qrImage: string | null };

export function ConnectWhatsApp({ locale }: { locale: Locale }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [conns, setConns] = useState<Conn[]>([]);
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [linkStatus, setLinkStatus] = useState<string | null>(null);
  const [qrImage, setQrImage] = useState<string | null>(null);

  const refresh = () => api<Conn[]>('/api/v1/whatsapp/connections').then((r) => r.ok && setConns(r.data));
  useEffect(() => { void refresh(); }, []);

  useEffect(() => {
    if (!linkingId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const r = await api<QrState>(`/api/v1/whatsapp/connections/${linkingId}/qr`);
      if (!live) return;
      if (!r.ok) {
        setMsg(t(locale, 'qrFailed'));
        setLinkingId(null);
        return;
      }
      setLinkStatus(r.data.status);
      setQrImage(r.data.qrImage);
      if (r.data.status === 'LINKED_DEVICE_QR_PENDING' && !r.data.qrImage) {
        setMsg(t(locale, 'qrExpired'));
      }
      if (r.data.status === 'LINKED_DEVICE_CONNECTED') {
        setMsg(t(locale, 'qrConnected'));
        setLinkingId(null);
        void refresh();
        return;
      }
      if (['FAILED', 'REAUTH_REQUIRED', 'DISCONNECTED'].includes(r.data.status)) {
        setMsg(t(locale, 'qrFailed'));
        setLinkingId(null);
        void refresh();
        return;
      }
      timer = setTimeout(() => { void poll(); }, 1800);
    };
    void poll();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [linkingId, locale]);

  async function start() {
    setBusy(true);
    setMsg(null);
    setQrImage(null);
    setLinkStatus('LINKED_DEVICE_CONNECTING');
    try {
      const r = await api<{ connectionId?: string; error?: string }>('/api/v1/whatsapp/connections', {
        method: 'POST', body: { accountType: 'WHATSAPP_LINKED_DEVICE' },
      });
      if (!r.ok || !r.data.connectionId) {
        setMsg(r.data.error === 'QR_SESSION_INIT_FAILED' ? t(locale, 'qrFailed') : t(locale, 'failed'));
        return;
      }
      setLinkingId(r.data.connectionId);
      void refresh();
    } catch {
      setMsg(t(locale, 'failed'));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect(id: string) {
    const r = await api<{ ok?: boolean }>(`/api/v1/whatsapp/connections/${id}`, { method: 'DELETE' });
    setMsg(r.ok ? t(locale, 'qrDisconnected') : t(locale, 'failed'));
    if (linkingId === id) { setLinkingId(null); setQrImage(null); }
    void refresh();
  }

  async function refreshQr(id: string) {
    setBusy(true);
    setMsg(null);
    const r = await api<{ status?: string }>(`/api/v1/whatsapp/connections/${id}/qr/refresh`, { method: 'POST' });
    if (!r.ok) { setMsg(t(locale, 'failed')); setBusy(false); return; }
    setLinkStatus(r.data.status ?? 'LINKED_DEVICE_CONNECTING');
    setQrImage(null);
    setMsg(null);
    setBusy(false);
  }

  async function syncTpl(id: string) {
    const r = await api<{ fetched?: number }>(`/api/v1/whatsapp/connections/${id}/templates/sync`, { method: 'POST' });
    setMsg(r.ok ? `${t(locale, 'synced')}: ${r.data.fetched ?? 0}` : t(locale, 'failed'));
  }

  return (
    <section className="card">
      <h2>{t(locale, 'connections')}</h2>
      <p className="hint">{t(locale, 'qrHint')}</p>
      <p className="alert">{t(locale, 'qrRisk')}</p>
      <button disabled={busy || linkingId !== null} onClick={() => { void start(); }}>
        {busy ? t(locale, 'connecting') : t(locale, 'connect')}
      </button>
      {linkingId && (
        <div className="card" aria-live="polite">
          <h3>{t(locale, 'qrWaiting')}</h3>
          {qrImage ? <img src={qrImage} alt={t(locale, 'qrImageAlt')} width="280" height="280" /> : <p>{linkStatus === 'LINKED_DEVICE_QR_PENDING' ? t(locale, 'qrExpired') : t(locale, 'connecting')}</p>}
          <p className="hint">{linkStatus === 'LINKED_DEVICE_QR_PENDING' ? t(locale, 'qrScanNow') : t(locale, 'connecting')}</p>
          <button disabled={busy} onClick={() => { void refreshQr(linkingId); }}>{t(locale, 'qrRefresh')}</button>
          <button className="ghost" onClick={() => { void disconnect(linkingId); }}>{t(locale, 'cancel')}</button>
        </div>
      )}
      {msg && <p role="status" className="hint">{msg}</p>}
      <ul className="list">
        {conns.map((c) => {
          const s = STATUS_LABEL[c.status] ?? { ar: c.status, en: c.status, tone: 'info' as const };
          const linked = c.account_type === 'WHATSAPP_LINKED_DEVICE';
          return (
            <li key={c.id}>
              <span className={`badge ${s.tone}`}>{s[locale]}</span>{' '}
              <bdi>{c.display_phone_number ?? c.display_name ?? c.id.slice(0, 8)}</bdi>
              {linked && c.status !== 'DISCONNECTED' && <button className="ghost" onClick={() => { void disconnect(c.id); }}>{t(locale, 'disconnect')}</button>}
              {!linked && ['ACTIVE', 'VERIFYING', 'DEGRADED'].includes(c.status) && <button className="ghost" onClick={() => { void syncTpl(c.id); }}>{t(locale, 'syncTpl')}</button>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
