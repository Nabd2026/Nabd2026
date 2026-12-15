import { asArr, asNum, asRec, asStr, parseMetaTimestamp, type Rec } from '../util/guards.ts';
import { sha256Hex, stableStringify } from '../util/hash.ts';
import { buildIdentity, hasAnyIdentity, looksLikeBsuid, normalizePhone, type ContactIdentity } from './identity.ts';

export const MESSAGE_TYPES = [
  'text', 'image', 'audio', 'video', 'document', 'sticker', 'location', 'contacts',
  'interactive', 'button', 'reaction', 'order', 'system', 'unsupported', 'unknown',
] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];
const MEDIA_TYPES = new Set<string>(['image', 'audio', 'video', 'document', 'sticker']);

export type MediaRef = { providerMediaId: string; mimeType: string | null; sha256: string | null; fileName: string | null };
export type MetaError = { code: number | null; title: string | null; message: string | null };

type Base = { eventKey: string; wabaId: string; phoneNumberId: string | null; displayPhoneNumber: string | null; field: string };

export type InboundMessageEvent = Base & {
  kind: 'MESSAGE'; providerMessageId: string; identity: ContactIdentity; messageType: MessageType; text: string | null;
  media: MediaRef | null; contextMessageId: string | null; providerTimestamp: Date | null; viaAd: boolean;
};
export type StatusEvent = Base & {
  kind: 'STATUS'; providerMessageId: string; status: 'sent' | 'delivered' | 'read' | 'failed' | 'deleted' | 'unknown';
  recipient: ContactIdentity; providerTimestamp: Date | null;
  pricing: { billable: boolean | null; category: string | null; model: string | null } | null; errors: MetaError[];
};
/** Message sent by the business from the WhatsApp Business app / a linked device (Coexistence `smb_message_echoes`). */
export type EchoEvent = Base & {
  kind: 'ECHO'; providerMessageId: string; recipient: ContactIdentity; messageType: MessageType; text: string | null;
  media: MediaRef | null; providerTimestamp: Date | null;
};
/** One message of the one-time Coexistence history sync. A RECORD only: no alerts, no automations. */
export type HistoryMessageEvent = Base & {
  kind: 'HISTORY_MESSAGE'; providerMessageId: string; direction: 'INBOUND' | 'OUTBOUND'; identity: ContactIdentity;
  messageType: MessageType; text: string | null; media: MediaRef | null; providerTimestamp: Date | null;
  phase: number | null; chunkOrder: number | null; deliveryStatus: string | null;
};
export type HistorySyncEvent = Base & {
  kind: 'HISTORY_SYNC'; declined: boolean; phase: number | null; chunkOrder: number | null; progress: number | null; errors: MetaError[];
};
export type ContactSyncEvent = Base & {
  kind: 'CONTACT_SYNC'; action: 'add' | 'edit' | 'remove' | 'unknown'; identity: ContactIdentity; providerTimestamp: Date | null;
};
export type AccountLifecycleEvent = Base & {
  kind: 'ACCOUNT_LIFECYCLE'; lifecycle: 'OFFBOARDED' | 'RECONNECTED' | 'PARTNER_ADDED' | 'PARTNER_REMOVED' | 'OTHER'; detail: string | null;
};
export type UserIdUpdateEvent = Base & { kind: 'USER_ID_UPDATE'; identity: ContactIdentity; previousBsuid: string | null; newBsuid: string | null };
export type UserPreferenceEvent = Base & {
  kind: 'USER_PREFERENCE'; identity: ContactIdentity; category: string | null; value: string | null; detail: string | null; providerTimestamp: Date | null;
};
export type OperationalEvent = Base & { kind: 'OPERATIONAL'; value: unknown };
export type UnknownEvent = Base & { kind: 'UNKNOWN'; reason: string; value: unknown };

export type NormalizedEvent =
  | InboundMessageEvent | StatusEvent | EchoEvent | HistoryMessageEvent | HistorySyncEvent | ContactSyncEvent
  | AccountLifecycleEvent | UserIdUpdateEvent | UserPreferenceEvent | OperationalEvent | UnknownEvent;

export type ParsedWebhook = { object: string | null; events: NormalizedEvent[]; problems: string[] };

/** Fields we persist for monitoring but do not interpret. Unknown fields become UNKNOWN events: never dropped silently. */
/** History-sync statuses (DELIVERED/READ/PLAYED/ERROR/PENDING/SENT) → the delivery vocabulary used everywhere else (null = unknown/pending). */
export function normalizeDeliveryStatus(s: string | null): 'sent' | 'delivered' | 'read' | 'failed' | null {
  switch ((s ?? '').toLowerCase()) {
    case 'sent': return 'sent';
    case 'delivered': return 'delivered';
    case 'read': case 'played': return 'read';
    case 'error': case 'failed': return 'failed';
    default: return null;
  }
}

export const OPERATIONAL_FIELDS: ReadonlySet<string> = new Set([
  'message_template_status_update', 'message_template_quality_update', 'message_template_components_update', 'template_category_update',
  'phone_number_quality_update', 'phone_number_name_update', 'account_alerts', 'account_review_update', 'business_capability_update',
  'flows', 'payment_configuration_update', 'calls', 'security', 'tracking_events',
]);

type Ctx = { wabaId: string; field: string; value: Rec; phoneNumberId: string | null; display: string | null };
const nonNull = <T>(x: T | null): x is T => x !== null;
const scope = (c: Ctx): string => c.phoneNumberId ?? c.wabaId;
const mk = (c: Ctx, eventKey: string): Base => ({ eventKey, wabaId: c.wabaId, phoneNumberId: c.phoneNumberId, displayPhoneNumber: c.display, field: c.field });
const fp = (c: Ctx, extra?: unknown): string => `fp:${c.field}:${sha256Hex(stableStringify({ w: c.wabaId, v: extra ?? c.value })).slice(0, 40)}`;
const unknownEv = (c: Ctx, reason: string, value: unknown = c.value): UnknownEvent => ({ ...mk(c, fp(c, value)), kind: 'UNKNOWN', reason, value });

function parseErrors(v: unknown): MetaError[] {
  return asArr(v).map(asRec).filter(nonNull).map((e) => ({ code: asNum(e['code']), title: asStr(e['title']), message: asStr(e['message']) }));
}

function toMessageType(v: unknown): MessageType {
  if (typeof v !== 'string') return 'unknown';
  return (MESSAGE_TYPES as readonly string[]).includes(v) ? (v as MessageType) : 'unsupported';
}

function extractText(type: MessageType, m: Rec): string | null {
  const field = (o: unknown, k: string): string | null => asStr(asRec(o)?.[k]);
  switch (type) {
    case 'text': return field(m['text'], 'body');
    case 'button': return field(m['button'], 'text');
    case 'interactive': {
      const i = asRec(m['interactive']);
      return i ? (field(i['button_reply'], 'title') ?? field(i['list_reply'], 'title')) : null;
    }
    case 'image': case 'video': case 'document': return field(m[type], 'caption');
    case 'reaction': return field(m['reaction'], 'emoji');
    case 'location': {
      const l = asRec(m['location']);
      return l ? ([asStr(l['name']), asStr(l['address'])].filter(nonNull).join(' — ') || null) : null;
    }
    default: return null;
  }
}

function extractMedia(type: MessageType, m: Rec): MediaRef | null {
  if (!MEDIA_TYPES.has(type)) return null;
  const o = asRec(m[type]);
  const id = asStr(o?.['id']);
  if (!o || !id) return null;
  return { providerMediaId: id, mimeType: asStr(o['mime_type']), sha256: asStr(o['sha256']), fileName: asStr(o['filename']) };
}

function parseMessagesField(c: Ctx, out: ParsedWebhook): void {
  const before = out.events.length;
  const contacts = asArr(c.value['contacts']).map(asRec).filter(nonNull);
  const pick = (from: string | null, uid: string | null): Rec | null => {
    const hit = contacts.find((x) => (from !== null && asStr(x['wa_id']) === from) || (uid !== null && asStr(x['user_id']) === uid));
    return hit ?? (contacts.length === 1 ? (contacts[0] ?? null) : null);
  };

  for (const raw of asArr(c.value['messages'])) {
    const m = asRec(raw);
    if (!m) continue;
    const id = asStr(m['id']);
    if (!id) { out.problems.push('MESSAGE_WITHOUT_ID'); out.events.push(unknownEv(c, 'MESSAGE_WITHOUT_ID', m)); continue; }
    const from = asStr(m['from']);
    const uid = asStr(m['from_user_id']) ?? asStr(m['user_id']);
    const identity = buildIdentity({ id: from, userId: uid, parentUserId: m['from_parent_user_id'] ?? m['parent_user_id'], contact: pick(from, uid) });
    if (!hasAnyIdentity(identity)) { out.problems.push(`MESSAGE_WITHOUT_IDENTITY:${id}`); out.events.push(unknownEv(c, 'MESSAGE_WITHOUT_IDENTITY', m)); continue; }
    const type = toMessageType(m['type']);
    out.events.push({
      ...mk(c, `msg:${scope(c)}:${id}`), kind: 'MESSAGE', providerMessageId: id, identity, messageType: type,
      text: extractText(type, m), media: extractMedia(type, m), contextMessageId: asStr(asRec(m['context'])?.['id']),
      providerTimestamp: parseMetaTimestamp(m['timestamp']), viaAd: asRec(m['referral']) !== null,
    });
  }

  for (const raw of asArr(c.value['statuses'])) {
    const s = asRec(raw);
    const id = asStr(s?.['id']);
    const st = asStr(s?.['status']);
    if (!s || !id || !st) { out.problems.push('STATUS_MALFORMED'); continue; }
    const status = (['sent', 'delivered', 'read', 'failed', 'deleted'] as const).find((x) => x === st) ?? 'unknown';
    const p = asRec(s['pricing']);
    out.events.push({
      ...mk(c, `sts:${scope(c)}:${id}:${st}`), kind: 'STATUS', providerMessageId: id, status,
      recipient: buildIdentity({ id: s['recipient_id'], userId: s['recipient_user_id'], parentUserId: s['recipient_parent_user_id'], contact: { username: s['username'] } }),
      providerTimestamp: parseMetaTimestamp(s['timestamp']),
      pricing: p ? { billable: typeof p['billable'] === 'boolean' ? p['billable'] : null, category: asStr(p['category']), model: asStr(p['pricing_model']) } : null,
      errors: parseErrors(s['errors']),
    });
  }

  const errs = parseErrors(c.value['errors']);
  if (errs.length > 0) out.events.push({ ...mk(c, fp(c, errs)), kind: 'OPERATIONAL', value: { errors: errs } });
  if (out.events.length === before) out.events.push(unknownEv(c, 'NO_RECOGNIZED_ITEMS'));
}

function parseEchoes(c: Ctx, out: ParsedWebhook): void {
  const before = out.events.length;
  for (const raw of asArr(c.value['message_echoes'])) {
    const e = asRec(raw);
    const id = asStr(e?.['id']);
    if (!e || !id) { out.problems.push('ECHO_MALFORMED'); continue; }
    const type = toMessageType(e['type']);
    out.events.push({
      ...mk(c, `echo:${scope(c)}:${id}`), kind: 'ECHO', providerMessageId: id,
      recipient: buildIdentity({ id: e['to'], userId: e['to_user_id'] ?? e['recipient_user_id'] }),
      messageType: type, text: extractText(type, e), media: extractMedia(type, e), providerTimestamp: parseMetaTimestamp(e['timestamp']),
    });
  }
  if (out.events.length === before) out.events.push(unknownEv(c, 'NO_ECHOES'));
}

function parseHistory(c: Ctx, out: ParsedWebhook): void {
  const business = normalizePhone(c.display);
  const before = out.events.length;
  for (const raw of asArr(c.value['history'])) {
    const h = asRec(raw);
    if (!h) continue;
    const md = asRec(h['metadata']);
    const phase = asNum(md?.['phase']);
    const chunkOrder = asNum(md?.['chunk_order']);
    const errors = parseErrors(h['errors']);
    out.events.push({
      ...mk(c, `hsync:${scope(c)}:${phase ?? 'x'}:${chunkOrder ?? 'x'}:${sha256Hex(stableStringify(h)).slice(0, 16)}`),
      kind: 'HISTORY_SYNC', declined: errors.length > 0, phase, chunkOrder, progress: asNum(md?.['progress']), errors,
    });
    for (const tRaw of asArr(h['threads'])) {
      const t = asRec(tRaw);
      if (!t) continue;
      const threadIdentity = buildIdentity({ id: t['id'], userId: t['user_id'] });
      for (const mRaw of asArr(t['messages'])) {
        const m = asRec(mRaw);
        const id = asStr(m?.['id']);
        if (!m || !id) continue;
        const from = asStr(m['from']);
        const type = toMessageType(m['type']);
        const outbound = business !== null && normalizePhone(from) === business;
        const identity = hasAnyIdentity(threadIdentity) ? threadIdentity : buildIdentity({ id: from, userId: m['from_user_id'] });
        if (!hasAnyIdentity(identity)) { out.problems.push(`HISTORY_WITHOUT_IDENTITY:${id}`); continue; }
        out.events.push({
          ...mk(c, `hist:${scope(c)}:${id}`), kind: 'HISTORY_MESSAGE', providerMessageId: id, direction: outbound ? 'OUTBOUND' : 'INBOUND',
          identity, messageType: type, text: extractText(type, m), media: extractMedia(type, m),
          providerTimestamp: parseMetaTimestamp(m['timestamp']), phase, chunkOrder, deliveryStatus: asStr(asRec(m['history_context'])?.['status']),
        });
      }
    }
  }
  if (out.events.length === before) out.events.push(unknownEv(c, 'EMPTY_HISTORY'));
}

function parseStateSync(c: Ctx, out: ParsedWebhook): void {
  const before = out.events.length;
  for (const raw of asArr(c.value['state_sync'])) {
    const s = asRec(raw);
    const contact = asRec(s?.['contact']);
    if (!s || !contact) continue;
    const identity = buildIdentity({ id: contact['phone_number'], contact: { profile: { name: asStr(contact['full_name']) ?? asStr(contact['first_name']) } } });
    if (!hasAnyIdentity(identity)) { out.problems.push('CONTACT_SYNC_WITHOUT_IDENTITY'); continue; }
    const action = (['add', 'edit', 'remove'] as const).find((a) => a === asStr(s['action'])) ?? 'unknown';
    const ts = parseMetaTimestamp(asRec(s['metadata'])?.['timestamp']);
    out.events.push({ ...mk(c, `csync:${scope(c)}:${identity.phone ?? identity.bsuid}:${action}:${ts?.getTime() ?? 0}`), kind: 'CONTACT_SYNC', action, identity, providerTimestamp: ts });
  }
  if (out.events.length === before) out.events.push(unknownEv(c, 'EMPTY_STATE_SYNC'));
}

function parseAccountLifecycle(c: Ctx, out: ParsedWebhook): void {
  const ev = (asStr(c.value['event']) ?? '').toUpperCase();
  const byField = c.field === 'account_offboarded' ? 'OFFBOARDED' : c.field === 'account_reconnected' ? 'RECONNECTED' : null;
  const lifecycle: AccountLifecycleEvent['lifecycle'] = byField
    ?? (ev.includes('OFFBOARD') ? 'OFFBOARDED' : ev.includes('RECONNECT') ? 'RECONNECTED'
      : ev === 'PARTNER_ADDED' ? 'PARTNER_ADDED' : ev === 'PARTNER_REMOVED' ? 'PARTNER_REMOVED' : 'OTHER');
  out.events.push({ ...mk(c, fp(c)), kind: 'ACCOUNT_LIFECYCLE', lifecycle, detail: ev || asStr(c.value['detail']) });
}

function parseUserIdUpdate(c: Ctx, out: ParsedWebhook): void {
  const lists = ['user_id_updates', 'user_id_update', 'contacts'].map((k) => asArr(c.value[k])).find((a) => a.length > 0);
  const items = lists ?? (c.value['user_id'] !== undefined ? [c.value] : []);
  const before = out.events.length;
  for (const raw of items) {
    const it = asRec(raw);
    if (!it) continue;
    const uid = it['user_id'];
    const u = asRec(uid);
    const previous = u ? asStr(u['previous'] ?? u['old'] ?? u['from']) : null;
    const next = u ? asStr(u['current'] ?? u['new'] ?? u['to']) : (looksLikeBsuid(uid) ? uid : null);
    if (!previous && !next) continue;
    out.events.push({
      ...mk(c, fp(c, it)), kind: 'USER_ID_UPDATE', previousBsuid: previous, newBsuid: next,
      identity: buildIdentity({ id: it['wa_id'], userId: next, contact: it }),
    });
  }
  if (out.events.length === before) out.events.push(unknownEv(c, 'USER_ID_UPDATE_UNPARSEABLE'));
}

function parseUserPreferences(c: Ctx, out: ParsedWebhook): void {
  const contacts = asArr(c.value['contacts']).map(asRec).filter(nonNull);
  const before = out.events.length;
  for (const raw of asArr(c.value['user_preferences'])) {
    const p = asRec(raw);
    if (!p) continue;
    const uid = asStr(p['user_id']);
    const wa = asStr(p['wa_id']);
    const contact = contacts.find((x) => (wa !== null && asStr(x['wa_id']) === wa) || (uid !== null && asStr(x['user_id']) === uid)) ?? null;
    const identity = buildIdentity({ id: wa, userId: uid, parentUserId: p['parent_user_id'], contact });
    if (!hasAnyIdentity(identity)) { out.problems.push('PREFERENCE_WITHOUT_IDENTITY'); continue; }
    const ts = parseMetaTimestamp(p['timestamp']);
    const category = asStr(p['category']);
    const value = asStr(p['value']);
    out.events.push({
      ...mk(c, `pref:${scope(c)}:${identity.bsuid ?? identity.phone}:${category}:${value}:${ts?.getTime() ?? 0}`),
      kind: 'USER_PREFERENCE', identity, category, value, detail: asStr(p['detail']), providerTimestamp: ts,
    });
  }
  if (out.events.length === before) out.events.push(unknownEv(c, 'EMPTY_PREFERENCES'));
}

function parseChange(c: Ctx, out: ParsedWebhook): void {
  const f = c.field;
  if (f === 'messages') return parseMessagesField(c, out);
  if (f === 'smb_message_echoes') return parseEchoes(c, out);
  if (f === 'history') return parseHistory(c, out);
  if (f === 'smb_app_state_sync') return parseStateSync(c, out);
  if (f === 'account_update' || f === 'account_offboarded' || f === 'account_reconnected') return parseAccountLifecycle(c, out);
  if (/user_id_update/.test(f)) return parseUserIdUpdate(c, out);
  if (f === 'user_preferences') return parseUserPreferences(c, out);
  if (OPERATIONAL_FIELDS.has(f)) { out.events.push({ ...mk(c, fp(c)), kind: 'OPERATIONAL', value: c.value }); return; }
  out.events.push(unknownEv(c, 'UNRECOGNIZED_FIELD'));
}

/**
 * Parses a Meta WhatsApp webhook body into normalized, idempotency-keyed events.
 * Never throws, never drops silently: anything unrecognized is returned as an UNKNOWN event + a `problems` entry.
 */
export function parseWebhookPayload(body: unknown): ParsedWebhook {
  const out: ParsedWebhook = { object: null, events: [], problems: [] };
  const root = asRec(body);
  if (!root) { out.problems.push('PAYLOAD_NOT_OBJECT'); return out; }
  out.object = asStr(root['object']);
  if (out.object !== 'whatsapp_business_account') out.problems.push('UNEXPECTED_OBJECT');
  const entries = asArr(root['entry']);
  if (entries.length === 0) out.problems.push('NO_ENTRIES');

  for (const entryRaw of entries) {
    const entry = asRec(entryRaw);
    if (!entry) { out.problems.push('ENTRY_NOT_OBJECT'); continue; }
    const wabaId = asStr(entry['id']) ?? 'unknown';
    for (const changeRaw of asArr(entry['changes'])) {
      const change = asRec(changeRaw);
      const field = asStr(change?.['field']) ?? 'unknown';
      const value = asRec(change?.['value']);
      if (!change || !value) { out.problems.push(`CHANGE_VALUE_MISSING:${field}`); continue; }
      const md = asRec(value['metadata']);
      parseChange({ wabaId, field, value, phoneNumberId: asStr(md?.['phone_number_id']), display: asStr(md?.['display_phone_number']) }, out);
    }
  }
  return out;
}
