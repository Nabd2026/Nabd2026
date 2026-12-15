import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GraphClient, MetaApiError, activateIfReady, completeEmbeddedSignup, decryptSecret,
  type ActivationEvidence, type AttemptRow, type ConnectionPatch, type ConnectionRepo, type ConnectionRow, type GraphPort, type Keyring,
} from '../src/index.ts';

const NOW = new Date('2026-11-23T10:00:00Z');
const keyring: Keyring = { currentKid: 'k1', keys: { k1: Buffer.alloc(32, 7) } };

class Repo implements ConnectionRepo {
  attempt: AttemptRow = { id: 'A1', tenantId: 'T1', userId: 'U1', connectionId: 'C1', expiresAt: new Date(NOW.getTime() + 600_000), usedAt: null };
  conn: ConnectionRow & Record<string, unknown> = { id: 'C1', tenantId: 'T1', accountType: 'WHATSAPP_BUSINESS_APP_COEXISTENCE', status: 'EMBEDDED_SIGNUP_STARTED', strictQr: true };
  patches: ConnectionPatch[] = [];
  audits: string[] = [];
  evidence: ActivationEvidence | null = null;
  async getAttempt(id: string) { return id === this.attempt.id ? this.attempt : null; }
  async consumeAttempt() { if (this.attempt.usedAt) return false; this.attempt.usedAt = NOW; return true; }
  async getConnection() { return this.conn; }
  async patchConnection(_id: string, p: ConnectionPatch) { this.patches.push(p); Object.assign(this.conn, p); }
  async getEvidence() { return this.evidence; }
  async audit(a: { action: string }) { this.audits.push(a.action); }
}
const fakeGraph = (over: Partial<GraphPort> = {}) => {
  const calls: string[] = [];
  const g: GraphPort = {
    exchangeCode: async () => { calls.push('exchange'); return { accessToken: 'EAAB-TOKEN-123', expiresInSec: 5_184_000 }; },
    subscribeApp: async () => { calls.push('subscribe'); },
    getPhoneNumber: async () => { calls.push('phone'); return { displayPhoneNumber: '+966 50 000 0001', verifiedName: 'متجر', qualityRating: 'GREEN', platformType: 'CLOUD_API' }; },
    requestCoexistenceSync: async (_p: string, _t: string, k: string) => { calls.push(`sync:${k}`); },
    ...over,
  };
  return { g, calls };
};
const ev = (event: string, data: object) => JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event, data, version: '5' });
const coex = ev('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', { messaging_account_ids: ['W1'], phone_number_id: 'P1', business_id: 'B1', is_on_biz_app: true });
const run = (r: Repo, g: GraphPort, o: { code?: string | null; event?: unknown; tenantId?: string; userId?: string } = {}) =>
  completeEmbeddedSignup({ repo: r, graph: g, keyring, clock: () => NOW }, { attemptId: 'A1', tenantId: o.tenantId ?? 'T1', userId: o.userId ?? 'U1', code: o.code === undefined ? 'CODE1' : o.code, signupEvent: o.event ?? coex });

test('coexistence QR flow: authorized → QR_CONFIRMED → webhook subscribed → VERIFYING (never ACTIVE), token only encrypted', async () => {
  const r = new Repo();
  const { g, calls } = fakeGraph();
  const out = await run(r, g);
  assert.deepEqual(out, { ok: true, connectionId: 'C1', status: 'VERIFYING', coexistence: true });
  assert.deepEqual(calls, ['exchange', 'subscribe', 'phone', 'sync:smb_app_state_sync', 'sync:history']);
  assert.deepEqual(r.patches.map((p) => p.status).filter(Boolean), ['META_AUTHORIZED', 'QR_CONFIRMED', 'WEBHOOK_SUBSCRIBED', 'VERIFYING']);
  assert.deepEqual([r.conn['wabaId'], r.conn['phoneNumberId'], r.conn['qrGate'], r.conn['webhookSubscribed'], r.conn['historySyncState']], ['W1', 'P1', 'PASSED', true, 'REQUESTED']);
  assert.equal(JSON.stringify(r.patches).includes('EAAB-TOKEN-123'), false); // plaintext token never reaches storage
  assert.equal(decryptSecret(r.conn['accessTokenEnc'] as never, keyring, 'tenant:T1:connection:C1:access_token'), 'EAAB-TOKEN-123');
  assert.throws(() => decryptSecret(r.conn['accessTokenEnc'] as never, keyring, 'tenant:T2:connection:C1:access_token'));
});

test('QR gate: an OTP completion is rejected BEFORE the code is exchanged; nothing is stored', async () => {
  const r = new Repo();
  const { g, calls } = fakeGraph();
  const out = await run(r, g, { event: ev('FINISH', { waba_id: 'W1', phone_number_id: 'P1', is_on_biz_app: false }) });
  assert.equal(out.ok === false && out.reason, 'OFFICIAL_QR_NOT_AVAILABLE');
  assert.match(out.ok === false ? (out.messageAr ?? '') : '', /QR/);
  assert.deepEqual(calls, []);
  assert.equal(r.conn.status, 'OFFICIAL_QR_NOT_AVAILABLE');
  assert.equal(r.conn['accessTokenEnc'], undefined);
});

test('attempts are single-use, tenant/user-bound and expire', async () => {
  const r = new Repo();
  const { g } = fakeGraph();
  assert.equal((await run(r, g, { tenantId: 'T2' })).ok, false);
  assert.equal((await run(r, g, { userId: 'U2' })).ok, false);
  assert.equal((await run(r, g)).ok, true);
  const again = new Repo(); again.attempt.usedAt = NOW;
  assert.deepEqual(await run(again, g), { ok: false, reason: 'ATTEMPT_USED' });
  const old = new Repo(); old.attempt.expiresAt = new Date(NOW.getTime() - 1);
  assert.deepEqual(await run(old, g), { ok: false, reason: 'ATTEMPT_EXPIRED' });
  const wrongState = new Repo(); wrongState.conn.status = 'DRAFT';
  assert.deepEqual(await run(wrongState, g), { ok: false, reason: 'ATTEMPT_INVALID' });
  const messenger = new Repo(); messenger.conn.accountType = 'WHATSAPP_MESSENGER_PERSONAL';
  assert.deepEqual(await run(messenger, g), { ok: false, reason: 'UNSUPPORTED_ACCOUNT_TYPE' });
});

test('cancel / popup error / ambiguous accounts / unrelated event / missing code', async () => {
  const { g } = fakeGraph();
  const reason = async (event: unknown, code: string | null = 'C') => { const r = new Repo(); const o = await run(r, g, { event, code }); return [o.ok === false ? o.reason : 'OK', r.conn.status]; };
  assert.deepEqual(await reason(ev('CANCEL', { current_step: 'PHONE_NUMBER_SETUP' })), ['CANCELLED', 'CANCELLED']);
  assert.deepEqual(await reason(ev('CANCEL', { error_message: 'x', error_id: '9' })), ['FAILED', 'FAILED']);
  assert.deepEqual(await reason(ev('FINISH', { messaging_account_ids: ['A', 'B'] })), ['AMBIGUOUS_ACCOUNTS', 'FAILED']);
  assert.deepEqual(await reason('garbage'), ['NOT_FINISHED', 'EMBEDDED_SIGNUP_STARTED']);
  assert.deepEqual(await reason(coex, null), ['MISSING_CODE', 'FAILED']);
});

test('Meta failure after the token was obtained → FAILED, token wiped, sanitized error code recorded', async () => {
  const r = new Repo();
  const { g } = fakeGraph({ subscribeApp: async () => { throw new MetaApiError('Meta API error 190', { httpStatus: 401, code: 190, subcode: null, fbtraceId: 'x', info: { category: 'REAUTH', retryable: false } }); } });
  const out = await run(r, g);
  assert.deepEqual(out, { ok: false, reason: 'META_ERROR' });
  assert.deepEqual([r.conn.status, r.conn['accessTokenEnc'], r.conn['lastErrorCode']], ['FAILED', null, '190']);
});

test('a failing history/contact sync request does NOT fail the connection', async () => {
  const r = new Repo();
  const { g } = fakeGraph({ requestCoexistenceSync: async () => { throw new Error('boom'); } });
  assert.equal((await run(r, g)).ok, true);
  assert.deepEqual([r.conn.status, r.conn['lastErrorCode']], ['VERIFYING', 'SYNC_REQUEST_FAILED']);
});

test('activateIfReady: only with complete, fresh evidence', async () => {
  const r = new Repo();
  r.conn.status = 'VERIFYING';
  const ok: ActivationEvidence = { accountType: 'WHATSAPP_BUSINESS_APP_COEXISTENCE', strictQr: true, authorized: true, qrGate: 'PASSED', phoneNumberKnown: true, webhookVerified: true, webhookSubscribed: true, apiCheckOkAt: new Date(NOW.getTime() - 60_000), firstEventOrOfficialVerificationAt: null };
  r.evidence = ok;
  assert.deepEqual(await activateIfReady(r, 'C1', NOW), { ok: false, missing: ['NO_EVENT_EVIDENCE'] });
  assert.equal(r.conn.status, 'VERIFYING');
  r.evidence = { ...ok, firstEventOrOfficialVerificationAt: NOW };
  assert.deepEqual(await activateIfReady(r, 'C1', NOW), { ok: true });
  assert.equal(r.conn.status, 'ACTIVE');
  assert.ok(r.audits.includes('CONNECTION_ACTIVATED'));
});

test('GraphClient: request shapes, bearer header, sanitized errors, version validation', async () => {
  const seen: { url: URL; init: RequestInit }[] = [];
  const res = (status: number, body: object) => new Response(JSON.stringify(body), { status });
  let next: Response = res(200, { access_token: 'EAAB-T', expires_in: 100 });
  const fetchImpl = (async (url: URL, init: RequestInit) => { seen.push({ url, init }); return next; }) as unknown as typeof fetch;
  const gc = new GraphClient({ version: 'v26.0', appId: 'APP', appSecret: 'SEC', fetchImpl });
  assert.deepEqual(await gc.exchangeCode('CODE'), { accessToken: 'EAAB-T', expiresInSec: 100 });
  assert.equal(seen[0]!.url.origin + seen[0]!.url.pathname, 'https://graph.facebook.com/v26.0/oauth/access_token');
  assert.deepEqual([seen[0]!.url.searchParams.get('client_id'), seen[0]!.url.searchParams.get('code')], ['APP', 'CODE']);

  next = res(200, { success: true });
  await gc.subscribeApp('W1', 'TOK');
  assert.equal(seen[1]!.init.method, 'POST');
  assert.equal((seen[1]!.init.headers as Record<string, string>)['authorization'], 'Bearer TOK');
  assert.equal(seen[1]!.url.search, ''); // token never in the URL
  next = res(200, { success: false });
  await assert.rejects(gc.subscribeApp('W1', 'TOK'), MetaApiError);

  next = res(400, { error: { message: 'Invalid token EAAB1234567890123456789012345 given', code: 190, fbtrace_id: 'F1' } });
  await assert.rejects(gc.getPhoneNumber('P1', 'TOK'), (e: unknown) => e instanceof MetaApiError && e.code === 190 && e.info.category === 'REAUTH' && !e.message.includes('EAAB1234567890123456789012345'));
  next = res(200, { display_phone_number: '+966 50', verified_name: 'N', quality_rating: 'GREEN', platform_type: 'CLOUD_API' });
  assert.equal((await gc.getPhoneNumber('P1', 'TOK')).qualityRating, 'GREEN');
  assert.equal(seen.at(-1)!.url.searchParams.get('fields'), 'display_phone_number,verified_name,quality_rating,platform_type');

  next = res(200, { data: { is_valid: true, scopes: ['whatsapp_business_management'], expires_at: 0 } });
  assert.deepEqual(await gc.debugToken('TOK'), { isValid: true, scopes: ['whatsapp_business_management'], expiresAt: null });
  assert.equal((seen.at(-1)!.init.headers as Record<string, string>)['authorization'], 'Bearer APP|SEC');

  const net = new GraphClient({ version: 'v26.0', appId: 'A', appSecret: 'S', fetchImpl: (async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch });
  await assert.rejects(net.getPhoneNumber('P', 'T'), (e: unknown) => e instanceof MetaApiError && e.info.retryable);
  assert.throws(() => new GraphClient({ version: '26', appId: 'A', appSecret: 'S' }));
});
