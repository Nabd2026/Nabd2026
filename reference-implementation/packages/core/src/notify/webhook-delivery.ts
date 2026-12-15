import { createHmac, timingSafeEqual } from 'node:crypto';
import { assertSafeOutboundUrl, SsrfError, type SafeUrlOptions } from '../security/ssrf.ts';

/** Stripe-style scheme: `t=<unix>,v1=<hex>` where v1 = HMAC-SHA256(secret, `${t}.${body}`). The timestamp defeats replay. */
export function signWebhook(secret: string, timestampSec: number, body: string): string {
  return `t=${timestampSec},v1=${createHmac('sha256', secret).update(`${timestampSec}.${body}`).digest('hex')}`;
}

/** Receiver-side helper (documented for customers; also used by our tests). */
export function verifyWebhookSignature(secret: string, header: string | undefined, body: string, nowSec: number, toleranceSec = 300): boolean {
  if (!header) return false;
  const parts = new Map(header.split(',').map((p) => { const i = p.indexOf('='); return [p.slice(0, i), p.slice(i + 1)] as const; }));
  const t = Number(parts.get('t'));
  const v1 = parts.get('v1');
  if (!Number.isInteger(t) || !v1 || !/^[a-f0-9]{64}$/.test(v1) || Math.abs(nowSec - t) > toleranceSec) return false;
  return timingSafeEqual(createHmac('sha256', secret).update(`${t}.${body}`).digest(), Buffer.from(v1, 'hex'));
}

export type DeliveryResult =
  | { ok: true; status: number }
  | { ok: false; retryable: boolean; reason: 'SSRF' | 'REDIRECT' | 'HTTP_4XX' | 'HTTP_429' | 'HTTP_5XX' | 'TIMEOUT' | 'NETWORK'; status?: number };

/**
 * Delivers ONE event to a customer-configured endpoint. The URL is re-validated on EVERY delivery (DNS can change), redirects are never followed,
 * the body of the response is ignored, and the payload carries no message text by default (data minimization).
 * NOTE: Node's fetch cannot pin the validated IP by itself: in production inject a `fetchImpl` built on an undici Agent whose `connect.lookup`
 * returns one of the validated IPs, otherwise a DNS-rebinding window remains between validation and connection.
 */
export async function deliverWebhook(
  ep: { url: string; secret: string }, event: { id: string; type: string; data: unknown },
  deps: { resolve: SafeUrlOptions['resolve']; fetchImpl?: typeof fetch; now?: () => number; timeoutMs?: number },
): Promise<DeliveryResult> {
  try { await assertSafeOutboundUrl(ep.url, { resolve: deps.resolve }); } catch (e) { if (e instanceof SsrfError) return { ok: false, retryable: false, reason: 'SSRF' }; throw e; }
  const nowSec = Math.floor((deps.now ?? Date.now)() / 1000);
  const body = JSON.stringify({ id: event.id, type: event.type, created: nowSec, data: event.data });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), deps.timeoutMs ?? 8000);
  try {
    const res = await (deps.fetchImpl ?? fetch)(ep.url, {
      method: 'POST', redirect: 'manual', signal: ctl.signal, body,
      headers: { 'content-type': 'application/json', 'user-agent': 'NABD-Webhook/2', 'x-nabd-event-id': event.id, 'x-nabd-signature': signWebhook(ep.secret, nowSec, body) },
    });
    void res.body?.cancel().catch(() => undefined);
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
    if (res.status >= 300 && res.status < 400) return { ok: false, retryable: false, reason: 'REDIRECT', status: res.status };
    if (res.status === 429) return { ok: false, retryable: true, reason: 'HTTP_429', status: res.status };
    if (res.status >= 500) return { ok: false, retryable: true, reason: 'HTTP_5XX', status: res.status };
    return { ok: false, retryable: false, reason: 'HTTP_4XX', status: res.status };
  } catch (e) {
    const aborted = (e as { name?: string }).name === 'AbortError';
    return { ok: false, retryable: true, reason: aborted ? 'TIMEOUT' : 'NETWORK' };
  } finally {
    clearTimeout(timer);
  }
}
