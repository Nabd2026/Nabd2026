import { createHmac, timingSafeEqual } from 'node:crypto';
import { safeEqual } from '../util/hash.ts';

/**
 * Verifies `X-Hub-Signature-256` over the RAW request bytes (never over re-serialized JSON).
 * Accepts several secrets to support zero-downtime App Secret rotation (current + previous).
 * Work is performed for every candidate secret (no early exit) to keep timing uniform.
 */
export function verifyMetaSignature(
  rawBody: Uint8Array,
  signatureHeader: string | null | undefined,
  appSecrets: string | readonly string[],
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  if (rawBody.byteLength === 0) return false;
  const hex = signatureHeader.slice('sha256='.length);
  if (!/^[a-f0-9]{64}$/i.test(hex)) return false;

  const received = Buffer.from(hex, 'hex');
  const list = (typeof appSecrets === 'string' ? [appSecrets] : [...appSecrets]).filter((s) => s.length > 0);
  if (list.length === 0) return false;

  let ok = false;
  for (const secret of list) {
    const expected = createHmac('sha256', secret).update(rawBody).digest();
    if (timingSafeEqual(expected, received)) ok = true;
  }
  return ok;
}

export type ChallengeResult =
  | { ok: true; challenge: string }
  | { ok: false; reason: 'BAD_MODE' | 'BAD_TOKEN' | 'BAD_CHALLENGE' };

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** GET verification handshake: `hub.mode`, `hub.verify_token`, `hub.challenge`. */
export function verifyWebhookChallenge(
  query: Record<string, string | string[] | undefined>,
  expectedToken: string,
): ChallengeResult {
  const mode = first(query['hub.mode']);
  const token = first(query['hub.verify_token']);
  const challenge = first(query['hub.challenge']);
  if (mode !== 'subscribe') return { ok: false, reason: 'BAD_MODE' };
  if (!expectedToken || typeof token !== 'string' || !safeEqual(token, expectedToken)) return { ok: false, reason: 'BAD_TOKEN' };
  // The challenge is reflected back: accept only a conservative alphabet to avoid reflecting arbitrary content.
  if (!challenge || !/^[A-Za-z0-9._~-]{1,256}$/.test(challenge)) return { ok: false, reason: 'BAD_CHALLENGE' };
  return { ok: true, challenge };
}
