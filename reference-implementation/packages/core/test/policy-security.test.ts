import test from 'node:test';
import assert from 'node:assert/strict';
import { CSW_MS, checkOutbound, decideAction, defaultMaxMps, type OutboundInput } from '../src/policy/outbound.ts';
import { PERMISSIONS, ROLES, ForbiddenError, assertCan, can, sameTenant } from '../src/policy/rbac.ts';
import { decryptSecret, encryptSecret, generateKeyBase64, parseKeyringFromEnv, rewrapEnvelope, type Keyring } from '../src/security/envelope.ts';
import { SsrfError, assertSafeOutboundUrl, isPrivateIp } from '../src/security/ssrf.ts';
import { csvCell, toCsv } from '../src/export/csv.ts';

const T0 = new Date('2026-11-23T10:00:00Z');
const base = (over: Partial<OutboundInput> = {}): OutboundInput => ({
  now: T0, tenantOutboundEnabled: true, connection: { status: 'ACTIVE', isCoexistence: true },
  recipient: { identity: { phone: '966512345678', bsuid: null, parentBsuid: null, username: null, displayName: null }, isBlocked: false, marketingOptIn: 'UNKNOWN', lastCustomerInboundAt: new Date(T0.getTime() - 3_600_000) },
  message: { kind: 'FREE_FORM', origin: 'HUMAN' }, approval: { approvedByUserId: null, approvedContentSha256: null, currentContentSha256: 'h1' },
  ...over,
});
const reasons = (o: Partial<OutboundInput>) => checkOutbound(base(o)).reasons;

test('outbound: human free-form inside the 24h window is allowed; BSUID is preferred for addressing', () => {
  const d = checkOutbound(base());
  assert.deepEqual([d.allowed, d.windowOpen, d.addressing, d.requiresApproval], [true, true, 'PHONE', false]);
  const withBoth = { ...base().recipient, identity: { ...base().recipient.identity, bsuid: 'US.1349' } };
  assert.equal(checkOutbound(base({ recipient: withBoth })).addressing, 'PHONE');                       // phone first (works today)
  assert.equal(checkOutbound(base({ recipient: withBoth, preferBsuid: true })).addressing, 'BSUID');   // opt-in once BSUID sending is confirmed
  assert.equal(checkOutbound(base({ recipient: { ...base().recipient, identity: { phone: null, bsuid: 'US.1349', parentBsuid: null, username: 'nb', displayName: null } } })).addressing, 'BSUID');
  assert.deepEqual(reasons({ recipient: { ...base().recipient, identity: { phone: null, bsuid: null, parentBsuid: null, username: 'x', displayName: null } } }), ['NO_ADDRESS']);
});

test('outbound: window boundary is exact (open 1ms before 24h, closed at 24h) and only CUSTOMER inbound counts', () => {
  const last = new Date('2026-11-22T10:00:00Z');
  const at = (now: Date) => checkOutbound(base({ now, recipient: { ...base().recipient, lastCustomerInboundAt: last } }));
  assert.equal(at(new Date(last.getTime() + CSW_MS - 1)).allowed, true);
  const closed = at(new Date(last.getTime() + CSW_MS));
  assert.deepEqual([closed.allowed, closed.reasons, closed.windowClosesAt?.toISOString()], [false, ['WINDOW_CLOSED_TEMPLATE_REQUIRED'], '2026-11-23T10:00:00.000Z']);
  assert.deepEqual(reasons({ recipient: { ...base().recipient, lastCustomerInboundAt: null } }), ['WINDOW_CLOSED_TEMPLATE_REQUIRED']);
});

test('outbound: templates (approval, marketing opt-in/out), connection, blocked, switch, budget, rate, accumulation', () => {
  const closedWin = { ...base().recipient, lastCustomerInboundAt: null };
  const tpl = (category: 'UTILITY' | 'MARKETING', approved = true) => ({ kind: 'TEMPLATE' as const, templateCategory: category, templateApproved: approved, origin: 'HUMAN' as const });
  assert.equal(checkOutbound(base({ recipient: closedWin, message: tpl('UTILITY') })).allowed, true);
  assert.deepEqual(reasons({ recipient: closedWin, message: tpl('UTILITY', false) }), ['TEMPLATE_NOT_APPROVED']);
  assert.deepEqual(reasons({ recipient: closedWin, message: tpl('MARKETING') }), ['MARKETING_OPT_IN_REQUIRED']);
  assert.deepEqual(reasons({ recipient: { ...closedWin, marketingOptIn: 'OPTED_OUT' }, message: tpl('MARKETING') }), ['RECIPIENT_OPTED_OUT']);
  assert.equal(checkOutbound(base({ recipient: { ...closedWin, marketingOptIn: 'OPTED_IN' }, message: tpl('MARKETING') })).allowed, true);
  assert.deepEqual(reasons({ connection: { status: 'DEGRADED', isCoexistence: true } }), ['CONNECTION_NOT_ACTIVE']);
  assert.deepEqual(reasons({ recipient: { ...base().recipient, isBlocked: true } }), ['RECIPIENT_BLOCKED']);
  assert.deepEqual(reasons({ tenantOutboundEnabled: false }), ['OUTBOUND_DISABLED']);
  assert.deepEqual(reasons({ budget: { limitMinor: 1000, usedMinor: 900, estimateMinor: 200 } }), ['BUDGET_EXCEEDED']);
  assert.deepEqual(reasons({ rate: { sentLastSecond: 20, maxPerSecond: defaultMaxMps(true) } }), ['RATE_LIMITED']);
  assert.deepEqual(reasons({ tenantOutboundEnabled: false, connection: { status: 'FAILED', isCoexistence: false } }), ['OUTBOUND_DISABLED', 'CONNECTION_NOT_ACTIVE']);
  assert.deepEqual([defaultMaxMps(true), defaultMaxMps(false)], [20, 80]);
});

test('outbound: AI/automation sends need a human approval bound to the exact content', () => {
  const ai = (approval: OutboundInput['approval']) => checkOutbound(base({ message: { kind: 'FREE_FORM', origin: 'AI' }, approval }));
  assert.deepEqual(ai({ approvedByUserId: null, approvedContentSha256: null, currentContentSha256: 'h1' }).reasons, ['APPROVAL_REQUIRED']);
  assert.deepEqual(ai({ approvedByUserId: 'u1', approvedContentSha256: 'OLD', currentContentSha256: 'h1' }).reasons, ['APPROVAL_STALE']);
  const good = ai({ approvedByUserId: 'u1', approvedContentSha256: 'h1', currentContentSha256: 'h1' });
  assert.deepEqual([good.allowed, good.requiresApproval], [true, true]);
});

test('automation actions: blocked contacts, record-only sources, webhook validation, WhatsApp send gating', () => {
  const ctx = { contactBlocked: false, isHistorical: false, direction: 'INBOUND' as const, tenantOutboundEnabled: false };
  assert.equal(decideAction('CREATE_ALERT', ctx).allow, true);
  assert.deepEqual(decideAction('CREATE_ALERT', { ...ctx, contactBlocked: true }).reasons, ['CONTACT_BLOCKED']);
  assert.deepEqual(decideAction('CREATE_ALERT', { ...ctx, isHistorical: true }).reasons, ['RECORD_ONLY_SOURCE']);
  assert.equal(decideAction('SAVE_RESULT', { ...ctx, isHistorical: true }).allow, true);
  assert.equal(decideAction('ADD_TAG', { ...ctx, direction: 'OUTBOUND' }).allow, true);
  assert.equal(decideAction('CREATE_LIVE_CARD', { ...ctx, direction: 'OUTBOUND' }).allow, false);
  assert.deepEqual(decideAction('NOTIFY_WEBHOOK', ctx).reasons, ['ENDPOINT_NOT_VALIDATED']);
  assert.equal(decideAction('NOTIFY_WEBHOOK', { ...ctx, webhookEndpointValidated: true }).allow, true);
  const send = decideAction('SEND_WHATSAPP_MESSAGE', ctx);
  assert.deepEqual([send.allow, send.requiresApproval, send.reasons], [false, true, ['OUTBOUND_DISABLED']]);
  assert.deepEqual(decideAction('SEND_WHATSAPP_MESSAGE', { ...ctx, tenantOutboundEnabled: true }), { allow: true, requiresApproval: true, reasons: [] });
});

test('rbac matrix (deny by default) and tenant isolation helper', () => {
  assert.equal(PERMISSIONS.every((p) => can('ADMIN', p)), true);
  assert.deepEqual(['rules:write', 'pii:read', 'radar:draft'].map((p) => can('OPERATOR', p as never)), [true, true, true]);
  assert.deepEqual(['rules:activate', 'radar:activate', 'outbound:enable', 'outbound:approve', 'users:manage', 'data:delete', 'messages:export', 'ai:configure'].map((p) => can('OPERATOR', p as never)), Array(8).fill(false));
  assert.deepEqual(['conversations:write', 'pii:read', 'rules:write'].map((p) => can('VIEWER', p as never)), [false, false, false]);
  assert.equal(can('VIEWER', 'conversations:read'), true);
  assert.throws(() => assertCan('VIEWER', 'rules:write'), ForbiddenError);
  assert.equal(ROLES.length, 3);
  assert.deepEqual([sameTenant('t1', 't1'), sameTenant('t1', 't2'), sameTenant('t1', null), sameTenant('', '')], [true, false, false, false]);
});

const kr = (current: string, ...kids: string[]): Keyring => ({ currentKid: current, keys: Object.fromEntries(kids.map((k) => [k, Buffer.alloc(32, k.charCodeAt(k.length - 1))])) });

test('envelope: round-trip (Arabic), AAD binding, tamper detection, randomized, no plaintext at rest', () => {
  const k = kr('k1', 'k1');
  const aad = 'tenant:t1:connection:c1:access_token';
  const secret = 'EAAB-توكن-سري-123';
  const env = encryptSecret(secret, k, aad);
  assert.equal(decryptSecret(env, k, aad), secret);
  assert.throws(() => decryptSecret(env, k, 'tenant:t2:connection:c1:access_token'));
  assert.equal(JSON.stringify(env).includes('EAAB'), false);
  assert.notDeepEqual(encryptSecret(secret, k, aad).data.ct, env.data.ct);
  const tampered = { ...env, data: { ...env.data, ct: env.data.ct.slice(0, -2) + (env.data.ct.endsWith('AA') ? 'BB' : 'AA') } };
  assert.throws(() => decryptSecret(tampered, k, aad));
});

test('envelope: key rotation via rewrap, old KEK can then be retired', () => {
  const aad = 'ctx';
  const env1 = encryptSecret('s3cret', kr('k1', 'k1'), aad);
  const rotating = kr('k2', 'k1', 'k2');
  assert.equal(decryptSecret(env1, rotating, aad), 's3cret');
  const env2 = rewrapEnvelope(env1, rotating);
  assert.equal(env2.kid, 'k2');
  assert.deepEqual(env2.data, env1.data);
  const retired = kr('k2', 'k2');
  assert.equal(decryptSecret(env2, retired, aad), 's3cret');
  assert.throws(() => decryptSecret(env1, retired, aad), /UNKNOWN_KEY_ID/);
  assert.equal(rewrapEnvelope(env2, retired), env2);
});

test('keyring parsing validates length/ids and never echoes key material', () => {
  const a = generateKeyBase64(), b = generateKeyBase64();
  const ok = parseKeyringFromEnv({ ENCRYPTION_KEYS: `2026-11:${a},2026-05:${b}`, ENCRYPTION_KEY_CURRENT: '2026-11' });
  assert.deepEqual([ok.currentKid, Object.keys(ok.keys).sort()], ['2026-11', ['2026-05', '2026-11']]);
  const err = (env: Record<string, string>) => { try { parseKeyringFromEnv(env); return ''; } catch (e) { return (e as Error).message; } };
  assert.match(err({}), /required/);
  assert.match(err({ ENCRYPTION_KEYS: 'k:AAAA', ENCRYPTION_KEY_CURRENT: 'k' }), /32 bytes/);
  assert.match(err({ ENCRYPTION_KEYS: `bad id:${a}`, ENCRYPTION_KEY_CURRENT: 'x' }), /Invalid key id/);
  assert.match(err({ ENCRYPTION_KEYS: `k:${a}`, ENCRYPTION_KEY_CURRENT: 'other' }), /not present/);
  assert.equal(err({ ENCRYPTION_KEYS: 'k:AAAA', ENCRYPTION_KEY_CURRENT: 'k' }).includes('AAAA'), false);
});

test('ssrf: private/loopback/metadata/IPv6 ranges are rejected', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::7f00:1', 'not-an-ip']) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) assert.equal(isPrivateIp(ip), false, ip);
});

test('ssrf: URL validation (scheme, credentials, port, hosts, DNS answers, rebinding mix)', async () => {
  const pub = async () => ['93.184.216.34'];
  const code = async (u: string, resolve = pub, extra = {}) => { try { await assertSafeOutboundUrl(u, { resolve, ...extra }); return 'OK'; } catch (e) { assert.ok(e instanceof SsrfError); return e.code; } };
  assert.equal(await code('https://api.example.com/v1'), 'OK');
  assert.equal(await code('http://api.example.com'), 'SCHEME_NOT_HTTPS');
  assert.equal(await code('https://user:pw@api.example.com'), 'CREDENTIALS_IN_URL');
  assert.equal(await code('https://api.example.com:8443'), 'PORT_NOT_ALLOWED');
  assert.equal(await code('https://api.example.com:8443', pub, { allowedPorts: [443, 8443] }), 'OK');
  assert.equal(await code('https://localhost/x'), 'BLOCKED_HOST');
  assert.equal(await code('https://db.internal/x'), 'BLOCKED_HOST');
  assert.equal(await code('https://[::1]/'), 'PRIVATE_ADDRESS');
  assert.equal(await code('https://2130706433/'), 'PRIVATE_ADDRESS'); // decimal IPv4 → 127.0.0.1
  assert.equal(await code('https://169.254.169.254/latest/meta-data'), 'PRIVATE_ADDRESS');
  assert.equal(await code('https://evil.example', async () => ['10.0.0.5']), 'PRIVATE_ADDRESS');
  assert.equal(await code('https://evil.example', async () => ['93.184.216.34', '127.0.0.1']), 'PRIVATE_ADDRESS');
  assert.equal(await code('https://evil.example', async () => []), 'NO_DNS_RESULT');
  assert.equal(await code('https://other.example', pub, { allowedHosts: ['api.example.com'] }), 'HOST_NOT_ALLOWED');
  assert.equal(await code('not a url'), 'BAD_URL');
  const r = await assertSafeOutboundUrl('https://api.example.com/v1', { resolve: pub });
  assert.deepEqual(r.ips, ['93.184.216.34']);
});

test('csv: formula injection neutralized, quoting, BOM, numbers/dates, Arabic untouched', () => {
  assert.equal(csvCell('=HYPERLINK("http://evil","x")'), `"'=HYPERLINK(""http://evil"",""x"")"`);
  assert.equal(csvCell('+1+1'), "'+1+1");
  assert.equal(csvCell('-2+3'), "'-2+3");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('  =1+1'), `"'  =1+1"`);
  assert.equal(csvCell(-5), '-5');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(csvCell('مرحبا بك'), 'مرحبا بك');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(new Date('2026-11-23T10:00:00Z')), '2026-11-23T10:00:00.000Z');
  const out = toCsv([{ n: 'سارة', t: '=cmd', v: 3 }], [{ key: 'n', header: 'الاسم' }, { key: 't', header: 'نص' }, { key: 'v', header: 'قيمة' }]);
  assert.equal(out, "\uFEFFالاسم,نص,قيمة\r\nسارة,'=cmd,3\r\n");
  assert.equal(toCsv([], [{ key: 'a', header: 'A' }], { bom: false, eol: '\n' }), 'A\n');
});
