import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GraphClient, MetaApiError, approveOutbound, buildCloudApiPayload, contentSha256, dispatchOutbound, requestOutbound, validateOutboundContent,
  type NewOutbound, type OutboundPatch, type OutboundRecord, type OutboundRepo, type SendContext,
} from '../src/index.ts';

const NOW = new Date('2026-11-23T10:00:00Z');
let clockNow = NOW;
const clock = () => clockNow;
const baseCtx = (over: Partial<SendContext> = {}): SendContext => ({
  connection: { status: 'ACTIVE', isCoexistence: true, phoneNumberId: 'PN1', accessToken: 'TOKEN-PLAIN' },
  recipient: { identity: { phone: '966512345678', bsuid: null, parentBsuid: null, username: null, displayName: null }, isBlocked: false, marketingOptIn: 'UNKNOWN', lastCustomerInboundAt: new Date(NOW.getTime() - 3600_000) },
  tenantOutboundEnabled: true, preferBsuid: false, sentLastSecond: 0, ...over,
});
class MemRepo implements OutboundRepo {
  rows = new Map<string, OutboundRecord>(); keys = new Map<string, string>(); n = 0; ctx: SendContext | null = baseCtx();
  async create(r: NewOutbound) {
    const ex = this.keys.get(r.idempotencyKey);
    if (ex) return { id: ex, duplicate: true };
    const id = `ob-${++this.n}`;
    this.rows.set(id, { ...r, id, approvedBy: null, approvedContentSha256: null, attempts: 0, nextAttemptAt: null, providerMessageId: null, lastErrorCode: null });
    this.keys.set(r.idempotencyKey, id);
    return { id, duplicate: false };
  }
  async get(id: string) { return this.rows.get(id) ?? null; }
  async update(id: string, p: OutboundPatch) { Object.assign(this.rows.get(id)!, p); }
  async context() { return this.ctx; }
}
const metaErr = (httpStatus: number | null, code: number | null, category: 'RATE_LIMIT' | 'TRANSIENT' | 'REAUTH' | 'WINDOW_CLOSED' | 'POLICY', retryable: boolean) =>
  new MetaApiError('x', { httpStatus, code, subcode: null, fbtraceId: null, info: { category, retryable } });
function setup() {
  clockNow = NOW;
  const repo = new MemRepo();
  const sent: { pn: string; token: string; payload: Record<string, unknown> }[] = [];
  const g = { fail: null as Error | null };
  const graph = { async sendMessage(pn: string, token: string, payload: Record<string, unknown>) { sent.push({ pn, token, payload }); if (g.fail) throw g.fail; return { messageId: 'wamid.OUT1' }; } };
  const req = (over: Partial<Parameters<typeof requestOutbound>[1]> = {}) => requestOutbound({ repo, clock }, {
    tenantId: 'T1', connectionId: 'C1', conversationId: 'V1', contactId: 'K1', idempotencyKey: `key-${repo.n + 1}-abcdefgh`, content: { kind: 'FREE_FORM', text: 'تم استلام طلبك' }, origin: 'HUMAN', createdBy: 'U1', ...over,
  });
  const send = (id: string, extra: { maxAttempts?: number } = {}) => dispatchOutbound({ repo, graph, clock, rng: () => 0.5, ...extra }, id);
  return { repo, sent, g, req, send };
}

test('human free-form inside the window: APPROVED by definition → SENT; token only reaches the Graph call', async () => {
  const { repo, sent, req, send } = setup();
  const r = await req();
  assert.ok(r.ok && r.status === 'APPROVED' && r.preview?.allowed === true && r.preview.addressing === 'PHONE');
  assert.deepEqual(await send(r.ok ? r.id : ''), { status: 'SENT', providerMessageId: 'wamid.OUT1' });
  assert.deepEqual(sent[0], { pn: 'PN1', token: 'TOKEN-PLAIN', payload: { messaging_product: 'whatsapp', recipient_type: 'individual', to: '966512345678', type: 'text', text: { body: 'تم استلام طلبك', preview_url: false } } });
  const rec = repo.rows.get('ob-1')!;
  assert.deepEqual([rec.status, rec.providerMessageId], ['SENT', 'wamid.OUT1']);
  assert.equal(JSON.stringify(rec).includes('TOKEN-PLAIN'), false);
});

test('AI/automation drafts wait for a human: permission, exact-content approval, stale hash, edit-after-approval all block', async () => {
  const { repo, sent, req, send } = setup();
  const r = await req({ origin: 'AI', createdBy: null });
  assert.ok(r.ok && r.status === 'PENDING_APPROVAL' && r.preview?.reasons.includes('APPROVAL_REQUIRED'));
  const id = r.ok ? r.id : '';
  const hash = r.ok ? r.contentSha256 : '';
  assert.deepEqual(await send(id), { status: 'SKIPPED', reason: 'STATUS_PENDING_APPROVAL' });
  assert.deepEqual(await approveOutbound({ repo }, { id, approverUserId: 'U2', approverCan: false, contentSha256Seen: hash }), { ok: false, reason: 'FORBIDDEN' });
  assert.deepEqual(await approveOutbound({ repo }, { id, approverUserId: 'U2', approverCan: true, contentSha256Seen: 'stale' }), { ok: false, reason: 'STALE_CONTENT' });
  assert.deepEqual(await approveOutbound({ repo }, { id: 'nope', approverUserId: 'U2', approverCan: true, contentSha256Seen: hash }), { ok: false, reason: 'NOT_FOUND' });
  assert.deepEqual(await approveOutbound({ repo }, { id, approverUserId: 'U2', approverCan: true, contentSha256Seen: hash }), { ok: true, status: 'APPROVED' });
  assert.deepEqual(await approveOutbound({ repo }, { id, approverUserId: 'U2', approverCan: true, contentSha256Seen: hash }), { ok: false, reason: 'NOT_PENDING' });
  // someone edits the stored text AFTER approval: the recomputed hash no longer matches → never sent
  (repo.rows.get(id)!.content as { text: string }).text = 'نص مختلف';
  const out = await send(id);
  assert.deepEqual([out.status, sent.length, repo.rows.get(id)!.lastErrorCode], ['FAILED', 0, 'APPROVAL_STALE']);
});

test('four-eyes option: the creator cannot approve their own draft', async () => {
  const { repo, req } = setup();
  const r = await req({ origin: 'AUTOMATION', createdBy: 'U1' });
  assert.deepEqual(await approveOutbound({ repo }, { id: r.ok ? r.id : '', approverUserId: 'U1', approverCan: true, contentSha256Seen: r.ok ? r.contentSha256 : '', fourEyes: true }), { ok: false, reason: 'SELF_APPROVAL' });
});

test('24h window: free-form after it is blocked (no send); an approved template goes through with components', async () => {
  const { repo, sent, req, send } = setup();
  repo.ctx = baseCtx({ recipient: { ...baseCtx().recipient, lastCustomerInboundAt: new Date(NOW.getTime() - 25 * 3600_000) } });
  const a = await req();
  assert.deepEqual(await send(a.ok ? a.id : ''), { status: 'FAILED', reason: 'WINDOW_CLOSED_TEMPLATE_REQUIRED' });
  assert.equal(sent.length, 0);
  const b = await req({ content: { kind: 'TEMPLATE', name: 'order_update', language: 'ar', bodyParams: ['A-100'] }, templateCategory: 'UTILITY', templateApproved: true });
  assert.equal((await send(b.ok ? b.id : '')).status, 'SENT');
  assert.deepEqual(sent[0]!.payload['template'], { name: 'order_update', language: { code: 'ar' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'A-100' }] }] });
  const c = await req({ content: { kind: 'TEMPLATE', name: 'promo', language: 'ar', bodyParams: [] }, templateCategory: 'MARKETING', templateApproved: true });
  assert.deepEqual(await send(c.ok ? c.id : ''), { status: 'FAILED', reason: 'MARKETING_OPT_IN_REQUIRED' });
});

test('rate limit defers (no failure) and the same message goes out once capacity returns', async () => {
  const { repo, sent, req, send } = setup();
  repo.ctx = baseCtx({ sentLastSecond: 20 });
  const r = await req();
  const id = r.ok ? r.id : '';
  assert.deepEqual(await send(id), { status: 'DEFERRED', reason: 'RATE_LIMITED' });
  assert.deepEqual([repo.rows.get(id)!.status, repo.rows.get(id)!.nextAttemptAt?.getTime()], ['QUEUED', NOW.getTime() + 1000]);
  assert.deepEqual(await send(id), { status: 'SKIPPED', reason: 'NOT_DUE' });
  repo.ctx = baseCtx(); clockNow = new Date(NOW.getTime() + 2000);
  assert.equal((await send(id)).status, 'SENT');
  assert.equal(sent.length, 1);
});

test('Meta errors: transient → backoff retry; window/auth/policy final; network = AMBIGUOUS (never auto-retried); in-flight rows are not re-sent', async () => {
  const { repo, sent, g, req, send } = setup();
  const r1 = await req(); const id1 = r1.ok ? r1.id : '';
  g.fail = metaErr(429, 130429, 'RATE_LIMIT', true);
  assert.deepEqual(await send(id1), { status: 'RETRY', reason: '130429' });
  const rec = repo.rows.get(id1)!;
  assert.deepEqual([rec.status, rec.attempts, rec.nextAttemptAt!.getTime() > NOW.getTime()], ['QUEUED', 1, true]);
  g.fail = null; clockNow = new Date(NOW.getTime() + 60_000);
  assert.equal((await send(id1)).status, 'SENT');
  assert.equal(repo.rows.get(id1)!.attempts, 2);

  const fails: [Error, string][] = [[metaErr(400, 131047, 'WINDOW_CLOSED', false), 'WINDOW_CLOSED'], [metaErr(401, 190, 'REAUTH', false), 'REAUTH_REQUIRED'], [metaErr(403, 131048, 'POLICY', false), 'POLICY:131048'], [metaErr(null, null, 'TRANSIENT', true), 'AMBIGUOUS_SEND'], [new Error('boom'), 'AMBIGUOUS_SEND']];
  for (const [err, code] of fails) {
    const r = await req(); const id = r.ok ? r.id : '';
    g.fail = err;
    assert.deepEqual(await send(id), { status: 'FAILED', reason: code });
    assert.deepEqual(await send(id), { status: 'SKIPPED', reason: 'STATUS_FAILED' });
  }
  const r2 = await req(); const id2 = r2.ok ? r2.id : '';
  g.fail = metaErr(500, 1, 'TRANSIENT', true);
  assert.equal((await send(id2, { maxAttempts: 1 })).status, 'FAILED'); // attempts exhausted
  const calls = sent.length;
  const stuck = await req(); const sid = stuck.ok ? stuck.id : '';
  await repo.update(sid, { status: 'QUEUED', nextAttemptAt: null }); // simulates a crash after the in-flight marker
  assert.deepEqual(await send(sid), { status: 'SKIPPED', reason: 'IN_FLIGHT' });
  assert.equal(sent.length, calls);
});

test('idempotency, content validation, connection problems, BSUID addressing', async () => {
  const { repo, sent, req, send } = setup();
  const a = await req({ idempotencyKey: 'same-key-12345' }); const b = await req({ idempotencyKey: 'same-key-12345' });
  assert.deepEqual([a.ok && a.duplicate, b.ok && b.duplicate, a.ok && b.ok && a.id === b.id], [false, true, true]);
  for (const bad of [{ kind: 'FREE_FORM', text: '' }, { kind: 'FREE_FORM', text: 'x'.repeat(4097) }, { kind: 'TEMPLATE', name: 'Bad Name', language: 'ar' }, { kind: 'TEMPLATE', name: 'ok_name', language: 'arabic' }, { kind: 'FREE_FORM', text: 'x', extra: 1 }, { kind: 'VIDEO' }, 'x']) {
    assert.equal((await req({ content: bad })).ok, false, JSON.stringify(bad));
  }
  assert.equal((await req({ idempotencyKey: 'short' })).ok, false);
  const c = await req(); const idc = c.ok ? c.id : '';
  repo.ctx = baseCtx({ connection: { ...baseCtx().connection, accessToken: null } });
  assert.deepEqual(await send(idc), { status: 'FAILED', reason: 'CONNECTION_UNAVAILABLE' });
  const only = { phone: null, bsuid: 'US.1349', parentBsuid: null, username: 'nb', displayName: null };
  repo.ctx = baseCtx({ recipient: { ...baseCtx().recipient, identity: only } });
  const d = await req(); await send(d.ok ? d.id : '');
  assert.deepEqual([sent.at(-1)!.payload['recipient'], 'to' in sent.at(-1)!.payload], ['US.1349', false]);
  repo.ctx = baseCtx({ preferBsuid: true, recipient: { ...baseCtx().recipient, identity: { ...only, phone: '966512345678' } } });
  const e = await req(); await send(e.ok ? e.id : '');
  assert.equal(sent.at(-1)!.payload['recipient'], 'US.1349');
  assert.equal(contentSha256({ kind: 'FREE_FORM', text: 'a' }) === contentSha256({ kind: 'FREE_FORM', text: 'b' }), false);
  assert.ok(validateOutboundContent({ kind: 'TEMPLATE', name: 'order_update', language: 'en_US' }).ok);
  assert.throws(() => buildCloudApiPayload({ phone: null, bsuid: null, parentBsuid: null, username: null, displayName: null }, { kind: 'FREE_FORM', text: 'x' }, 'PHONE'), /NO_PHONE/);
});

test('GraphClient.sendMessage: bearer header, JSON body, returns the provider id; missing id is an error', async () => {
  const seen: { url: URL; init: RequestInit }[] = [];
  let body: object = { messages: [{ id: 'wamid.ZZ' }] };
  const fetchImpl = (async (url: URL, init: RequestInit) => { seen.push({ url, init }); return new Response(JSON.stringify(body), { status: 200 }); }) as unknown as typeof fetch;
  const gc = new GraphClient({ version: 'v26.0', appId: 'A', appSecret: 'S', fetchImpl });
  assert.deepEqual(await gc.sendMessage('PN9', 'TOK', { type: 'text' }), { messageId: 'wamid.ZZ' });
  assert.equal(seen[0]!.url.pathname, '/v26.0/PN9/messages');
  assert.equal((seen[0]!.init.headers as Record<string, string>)['authorization'], 'Bearer TOK');
  assert.equal(seen[0]!.url.search, '');
  body = { messages: [] };
  await assert.rejects(gc.sendMessage('PN9', 'TOK', {}), MetaApiError);
});
