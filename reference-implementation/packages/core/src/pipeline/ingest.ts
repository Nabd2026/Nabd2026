import { verifyMetaSignature } from '../meta/signature.ts';
import { asArr, asRec, asStr } from '../util/guards.ts';
import { sha256Hex } from '../util/hash.ts';
import type { IngestStore } from './ports.ts';

export const WEBHOOK_MAX_BYTES = 3 * 1024 * 1024; // Meta caps payloads at 3 MB

export type IngestInput = {
  rawBody: Uint8Array;
  signature256: string | null | undefined;
  appSecrets: readonly string[];
  correlationId: string;
  now: Date;
  maxBytes?: number;
  onRejected?: (reason: 'TOO_LARGE' | 'BAD_SIGNATURE') => void;
};
export type IngestOutcome = { status: 200 | 401 | 413 | 500; body: string; eventId?: string; duplicate?: boolean };

/**
 * The webhook gateway contract:
 *  1. size cap → 2. HMAC over RAW bytes (reject BEFORE persisting) → 3. ONE transaction: durable event + outbox row → 4. answer exactly 200.
 * Any storage failure answers 500 so Meta redelivers (it retries for up to 7 days). No AI, no business logic, no network I/O here.
 * A signed payload that is not valid JSON is still persisted (forensics) and answered 200: retrying could never fix it.
 */
export async function ingestWebhook(store: IngestStore, input: IngestInput): Promise<IngestOutcome> {
  if (input.rawBody.byteLength > (input.maxBytes ?? WEBHOOK_MAX_BYTES)) { input.onRejected?.('TOO_LARGE'); return { status: 413, body: 'payload too large' }; }
  if (!verifyMetaSignature(input.rawBody, input.signature256, input.appSecrets)) { input.onRejected?.('BAD_SIGNATURE'); return { status: 401, body: 'invalid signature' }; }

  const rawBody = Buffer.from(input.rawBody).toString('utf8');
  const wabaIds = new Set<string>();
  const phoneNumberIds = new Set<string>();
  try {
    for (const e of asArr(asRec(JSON.parse(rawBody))?.['entry'])) {
      const entry = asRec(e);
      const id = asStr(entry?.['id']);
      if (id) wabaIds.add(id);
      for (const c of asArr(entry?.['changes'])) {
        const pn = asStr(asRec(asRec(asRec(c)?.['value'])?.['metadata'])?.['phone_number_id']);
        if (pn) phoneNumberIds.add(pn);
      }
    }
  } catch { /* persisted anyway; the worker marks it FAILED (INVALID_JSON) */ }

  try {
    const result = await store.withTransaction(async (tx) => {
      const ev = await tx.insertWebhookEvent({
        payloadSha256: sha256Hex(input.rawBody), rawBody, wabaIds: [...wabaIds], phoneNumberIds: [...phoneNumberIds],
        correlationId: input.correlationId, receivedAt: input.now,
      });
      if (!ev.duplicate) await tx.insertOutbox({ topic: 'webhook.received', aggregateId: ev.id, payload: { eventId: ev.id }, availableAt: input.now });
      return ev;
    });
    return { status: 200, body: 'OK', eventId: result.id, duplicate: result.duplicate };
  } catch {
    return { status: 500, body: 'storage unavailable' };
  }
}
