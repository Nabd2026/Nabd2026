import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDeliveryStatus, parseWebhookPayload, type NormalizedEvent } from '../src/meta/webhook-parser.ts';

const envelope = (field: string, value: object, wabaId = 'WABA1') => ({ object: 'whatsapp_business_account', entry: [{ id: wabaId, changes: [{ field, value }] }] });
const md = { messaging_product: 'whatsapp', metadata: { display_phone_number: '966500000001', phone_number_id: 'PN1' } };
const only = <K extends NormalizedEvent['kind']>(events: NormalizedEvent[], kind: K) => events.filter((e): e is Extract<NormalizedEvent, { kind: K }> => e.kind === kind);

test('text message from a phone user', () => {
  const p = parseWebhookPayload(envelope('messages', {
    ...md, contacts: [{ profile: { name: 'سارة' }, wa_id: '966512345678' }],
    messages: [{ from: '966512345678', id: 'wamid.A', timestamp: '1790000000', type: 'text', text: { body: 'أحتاج صيانة لابتوب' } }],
  }));
  const [m] = only(p.events, 'MESSAGE');
  assert.ok(m);
  assert.equal(m.providerMessageId, 'wamid.A');
  assert.equal(m.identity.phone, '966512345678');
  assert.equal(m.identity.displayName, 'سارة');
  assert.equal(m.text, 'أحتاج صيانة لابتوب');
  assert.equal(m.eventKey, 'msg:PN1:wamid.A');
  assert.equal(m.providerTimestamp?.toISOString(), new Date(1790000000 * 1000).toISOString());
  assert.deepEqual(p.problems, []);
});

test('BSUID-only (username) message: no phone anywhere, still a valid identity', () => {
  const p = parseWebhookPayload(envelope('messages', {
    ...md, contacts: [{ profile: { name: 'N', username: 'nehemiah.babel' }, user_id: 'US.13491208655302741918' }],
    messages: [{ from_user_id: 'US.13491208655302741918', id: 'wamid.B', timestamp: '1790000001', type: 'text', text: { body: 'hi' } }],
  }));
  const [m] = only(p.events, 'MESSAGE');
  assert.ok(m);
  assert.equal(m.identity.phone, null);
  assert.equal(m.identity.bsuid, 'US.13491208655302741918');
  assert.equal(m.identity.username, 'nehemiah.babel');
});

test('phone + BSUID together (user without username after BSUID rollout)', () => {
  const p = parseWebhookPayload(envelope('messages', {
    ...md, contacts: [{ profile: { name: 'A' }, wa_id: '16505551234', user_id: 'US.1349' }],
    messages: [{ from: '16505551234', from_user_id: 'US.1349', id: 'wamid.C', timestamp: '1790000002', type: 'text', text: { body: 'x' } }],
  }));
  const [m] = only(p.events, 'MESSAGE');
  assert.deepEqual([m?.identity.phone, m?.identity.bsuid], ['16505551234', 'US.1349']);
});

test('message without any identity or id is surfaced as UNKNOWN + problem (never dropped silently)', () => {
  const p = parseWebhookPayload(envelope('messages', { ...md, messages: [{ id: 'wamid.X', type: 'text', text: { body: 'x' } }, { from: '966512345678', type: 'text' }] }));
  assert.equal(only(p.events, 'MESSAGE').length, 0);
  assert.equal(only(p.events, 'UNKNOWN').length, 2);
  assert.ok(p.problems.some((x) => x.startsWith('MESSAGE_WITHOUT_IDENTITY')));
  assert.ok(p.problems.includes('MESSAGE_WITHOUT_ID'));
});

test('type-specific text extraction + media refs + context + ad referral', () => {
  const p = parseWebhookPayload(envelope('messages', {
    ...md, contacts: [{ wa_id: '966512345678' }],
    messages: [
      { from: '966512345678', id: 'm1', timestamp: '1790000010', type: 'image', image: { id: 'MEDIA1', mime_type: 'image/jpeg', sha256: 'abc', caption: 'جهاز معطل' } },
      { from: '966512345678', id: 'm2', timestamp: '1790000011', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'b1', title: 'نعم' } } },
      { from: '966512345678', id: 'm3', timestamp: '1790000012', type: 'reaction', reaction: { message_id: 'm1', emoji: '👍' } },
      { from: '966512345678', id: 'm4', timestamp: '1790000013', type: 'location', location: { latitude: 1, longitude: 2, name: 'المتجر', address: 'الرياض' } },
      { from: '966512345678', id: 'm5', timestamp: '1790000014', type: 'weird_new_type' },
      { from: '966512345678', id: 'm6', timestamp: '1790000015', type: 'text', text: { body: 'رد' }, context: { id: 'm1' }, referral: { source_id: 'AD1' } },
    ],
  }));
  const ms = only(p.events, 'MESSAGE');
  assert.equal(ms[0]?.text, 'جهاز معطل');
  assert.deepEqual(ms[0]?.media, { providerMediaId: 'MEDIA1', mimeType: 'image/jpeg', sha256: 'abc', fileName: null });
  assert.equal(ms[1]?.text, 'نعم');
  assert.equal(ms[2]?.text, '👍');
  assert.equal(ms[3]?.text, 'المتجر — الرياض');
  assert.equal(ms[4]?.messageType, 'unsupported');
  assert.equal(ms[5]?.contextMessageId, 'm1');
  assert.equal(ms[5]?.viaAd, true);
});

test('status: delivered with pricing + username; failed with Meta errors; malformed status reported', () => {
  const p = parseWebhookPayload(envelope('messages', {
    ...md,
    statuses: [
      { id: 'wamid.S1', status: 'delivered', timestamp: '1790000100', recipient_id: '966512345678', pricing: { billable: true, pricing_model: 'PMP', category: 'service' } },
      { id: 'wamid.S2', status: 'failed', timestamp: '1790000101', recipient_user_id: 'US.1349', username: 'nb', errors: [{ code: 131047, title: 'Re-engagement message', message: 'More than 24 hours' }] },
      { status: 'read' },
    ],
  }));
  const [s1, s2] = only(p.events, 'STATUS');
  assert.deepEqual(s1?.pricing, { billable: true, category: 'service', model: 'PMP' });
  assert.equal(s1?.eventKey, 'sts:PN1:wamid.S1:delivered');
  assert.equal(s2?.status, 'failed');
  assert.equal(s2?.recipient.bsuid, 'US.1349');
  assert.equal(s2?.recipient.username, 'nb');
  assert.equal(s2?.errors[0]?.code, 131047);
  assert.ok(p.problems.includes('STATUS_MALFORMED'));
});

test('coexistence echo (smb_message_echoes) from the Business app', () => {
  const p = parseWebhookPayload(envelope('smb_message_echoes', {
    ...md, message_echoes: [{ from: '966500000001', to: '966512345678', id: 'wamid.E1', timestamp: '1790000200', type: 'text', text: { body: 'تم، سنتواصل معك' } }],
  }));
  const [e] = only(p.events, 'ECHO');
  assert.equal(e?.recipient.phone, '966512345678');
  assert.equal(e?.text, 'تم، سنتواصل معك');
  assert.equal(e?.eventKey, 'echo:PN1:wamid.E1');
});

test('coexistence history: direction from business number, progress + declined variants', () => {
  const approved = parseWebhookPayload(envelope('history', {
    ...md, history: [{
      metadata: { phase: 1, chunk_order: 2, progress: 40 },
      threads: [{ id: '966512345678', messages: [
        { from: '966512345678', id: 'h1', timestamp: '1780000000', type: 'text', text: { body: 'قديم' }, history_context: { status: 'READ' } },
        { from: '966500000001', id: 'h2', timestamp: '1780000100', type: 'text', text: { body: 'رد قديم' }, history_context: { status: 'DELIVERED' } },
      ] }],
    }],
  }));
  const hm = only(approved.events, 'HISTORY_MESSAGE');
  assert.deepEqual(hm.map((x) => x.direction), ['INBOUND', 'OUTBOUND']);
  assert.equal(hm[0]?.deliveryStatus, 'READ');
  const sync = only(approved.events, 'HISTORY_SYNC')[0];
  assert.deepEqual([sync?.declined, sync?.phase, sync?.chunkOrder, sync?.progress], [false, 1, 2, 40]);

  const declined = parseWebhookPayload(envelope('history', {
    ...md, history: [{ errors: [{ code: 2593109, title: 'History sync is turned off by the business from the WhatsApp Business App', message: 'x' }] }],
  }));
  const d = only(declined.events, 'HISTORY_SYNC')[0];
  assert.equal(d?.declined, true);
  assert.equal(only(declined.events, 'HISTORY_MESSAGE').length, 0);
});

test('coexistence contact sync (smb_app_state_sync)', () => {
  const p = parseWebhookPayload(envelope('smb_app_state_sync', {
    ...md, state_sync: [{ type: 'contact', contact: { full_name: 'خالد', first_name: 'خالد', phone_number: '966555000111' }, action: 'add', metadata: { timestamp: '1790000300' } }],
  }));
  const [c] = only(p.events, 'CONTACT_SYNC');
  assert.deepEqual([c?.action, c?.identity.phone, c?.identity.displayName], ['add', '966555000111', 'خالد']);
});

test('account lifecycle: offboarded / reconnected / partner removed / other', () => {
  const k = (field: string, value: object) => only(parseWebhookPayload(envelope(field, { ...md, ...value })).events, 'ACCOUNT_LIFECYCLE')[0]?.lifecycle;
  assert.equal(k('account_update', { event: 'ACCOUNT_OFFBOARDED' }), 'OFFBOARDED');
  assert.equal(k('account_reconnected', {}), 'RECONNECTED');
  assert.equal(k('account_offboarded', {}), 'OFFBOARDED');
  assert.equal(k('account_update', { event: 'PARTNER_REMOVED' }), 'PARTNER_REMOVED');
  assert.equal(k('account_update', { event: 'SOMETHING_NEW' }), 'OTHER');
});

test('user preferences (marketing opt-out) and BSUID rotation', () => {
  const pref = parseWebhookPayload(envelope('user_preferences', {
    ...md, contacts: [{ wa_id: '16505551234', user_id: 'US.1349', profile: { name: 'A' } }],
    user_preferences: [{ wa_id: '16505551234', user_id: 'US.1349', detail: 'User requested to stop marketing messages', category: 'marketing_messages', value: 'stop', timestamp: '1790000400' }],
  }));
  const [u] = only(pref.events, 'USER_PREFERENCE');
  assert.deepEqual([u?.value, u?.category, u?.identity.bsuid, u?.identity.phone], ['stop', 'marketing_messages', 'US.1349', '16505551234']);

  const rot = parseWebhookPayload(envelope('user_id_update', { ...md, user_id_updates: [{ wa_id: '16505551234', user_id: { previous: 'US.OLD1', current: 'US.NEW1' } }] }));
  const [r] = only(rot.events, 'USER_ID_UPDATE');
  assert.deepEqual([r?.previousBsuid, r?.newBsuid, r?.identity.bsuid], ['US.OLD1', 'US.NEW1', 'US.NEW1']);
});

test('operational + unknown fields are preserved, bad payloads never throw', () => {
  const op = parseWebhookPayload(envelope('phone_number_quality_update', { ...md, event: 'FLAGGED' }));
  assert.equal(op.events[0]?.kind, 'OPERATIONAL');
  const unk = parseWebhookPayload(envelope('brand_new_field_2027', { ...md, anything: 1 }));
  assert.equal(unk.events[0]?.kind, 'UNKNOWN');
  assert.ok(parseWebhookPayload(null).problems.includes('PAYLOAD_NOT_OBJECT'));
  assert.ok(parseWebhookPayload({ object: 'page', entry: [] }).problems.includes('UNEXPECTED_OBJECT'));
  assert.ok(parseWebhookPayload({ object: 'whatsapp_business_account' }).problems.includes('NO_ENTRIES'));
  assert.doesNotThrow(() => parseWebhookPayload({ object: 'whatsapp_business_account', entry: [null, 5, { id: 1, changes: [null, { field: 'messages' }] }] }));
});

test('event keys are deterministic (idempotency) and a multi-change batch is flattened', () => {
  const body = {
    object: 'whatsapp_business_account',
    entry: [{ id: 'W', changes: [
      { field: 'messages', value: { ...md, contacts: [{ wa_id: '966512345678' }], messages: [{ from: '966512345678', id: 'a', timestamp: '1790000000', type: 'text', text: { body: '1' } }] } },
      { field: 'messages', value: { ...md, statuses: [{ id: 'b', status: 'sent', timestamp: '1790000001', recipient_id: '966512345678' }] } },
    ] }],
  };
  const k1 = parseWebhookPayload(body).events.map((e) => e.eventKey);
  const k2 = parseWebhookPayload(structuredClone(body)).events.map((e) => e.eventKey);
  assert.deepEqual(k1, k2);
  assert.deepEqual(k1, ['msg:PN1:a', 'sts:PN1:b:sent']);
});

test('history delivery statuses are normalized to the shared vocabulary', () => {
  assert.deepEqual(['READ', 'PLAYED', 'DELIVERED', 'SENT', 'ERROR', 'PENDING', null, 'weird'].map((x) => normalizeDeliveryStatus(x)), ['read', 'read', 'delivered', 'sent', 'failed', null, null, null]);
});
