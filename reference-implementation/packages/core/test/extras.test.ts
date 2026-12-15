import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  AIProviderError, GraphClient, MemoryTemplateRepo, OpenAICompatibleProvider, checkUserChange, createAiFromEnv, dispatchOutbound, evaluateGolden, generatePassword, hashPassword,
  cardsCsv, messagesCsv, parseTemplateList, requestOutbound, syncTemplates, templateLookupFrom,
  type AIProviderRequest, type NewOutbound, type OutboundPatch, type OutboundRecord, type OutboundRepo, type SendContext, type TemplateInfo,
} from '../src/index.ts';

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
const fakeFetch = (h: Handler): typeof fetch => (async (url: unknown, init?: RequestInit) => h(String(url), init ?? {})) as unknown as typeof fetch;
const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
const req: AIProviderRequest = { task: 'CLASSIFY', systemVersion: 'v', system: 'SYS', user: 'USR', schemaName: 'analysis', schema: { type: 'object' }, timeoutMs: 200 };
const completion = (content: string, extra: object = {}) => ({ model: 'gpt-x-2026', choices: [{ finish_reason: 'stop', message: { content } }], usage: { prompt_tokens: 11, completion_tokens: 6 }, ...extra });

test('openai-compatible: request shape (strict json_schema, auth only when keyed, base URL normalized) and response parsing', async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const mk = (o: object = {}) => new OpenAICompatibleProvider({ baseUrl: 'https://llm.example.com/v1/', model: 'gpt-x', apiKey: 'sk-secret', fetchImpl: fakeFetch((url, init) => { seen = { url, init }; return json(completion('{"ok":true}')); }), ...o });
  const p = mk();
  assert.equal(p.name, 'openai-compatible:llm.example.com:gpt-x');
  const r = await p.generateStructured<{ ok: boolean }>(req);
  assert.deepEqual([r.data.ok, r.model, r.usage], [true, 'gpt-x-2026', { inputTokens: 11, outputTokens: 6 }]);
  assert.equal(seen!.url, 'https://llm.example.com/v1/chat/completions');
  assert.equal((seen!.init.headers as Record<string, string>)['authorization'], 'Bearer sk-secret');
  const body = JSON.parse(String(seen!.init.body));
  assert.deepEqual([body.model, body.temperature, body.max_tokens, body.messages[0], body.response_format.type, body.response_format.json_schema.strict, body.response_format.json_schema.name], ['gpt-x', 0, 1024, { role: 'system', content: 'SYS' }, 'json_schema', true, 'analysis']);
  await mk({ maxTokensParam: 'max_completion_tokens' }).generateStructured(req);
  const b2 = JSON.parse(String(seen!.init.body));
  assert.deepEqual(['max_completion_tokens' in b2, 'max_tokens' in b2], [true, false]);
  await mk({ structured: 'json_object' }).generateStructured(req);
  const b3 = JSON.parse(String(seen!.init.body));
  assert.deepEqual([b3.response_format, b3.messages[0].content.includes('JSON Schema')], [{ type: 'json_object' }, true]);
  await new OpenAICompatibleProvider({ baseUrl: 'http://localhost:11434/v1', model: 'qwen3', fetchImpl: fakeFetch((_u, init) => { assert.equal('authorization' in (init.headers as object), false); return json(completion('{}')); }) }).generateStructured(req); // local server, no key
});

test('openai-compatible: error taxonomy, no key leakage, health check', async () => {
  const mk = (h: Handler) => new OpenAICompatibleProvider({ baseUrl: 'https://llm.example.com/v1', model: 'm', apiKey: 'sk-secret', fetchImpl: fakeFetch(h) });
  const kind = async (h: Handler) => { try { await mk(h).generateStructured(req); return null; } catch (e) { assert.ok(e instanceof AIProviderError); assert.equal(e.message.includes('sk-secret'), false); return `${e.kind}:${e.retryable}`; } };
  assert.equal(await kind(() => json({ choices: [{ finish_reason: 'stop', message: { refusal: 'no', content: null } }] })), 'REFUSAL:false');
  assert.equal(await kind(() => json({ choices: [{ finish_reason: 'content_filter', message: { content: '' } }] })), 'REFUSAL:false');
  assert.equal(await kind(() => json({ choices: [{ finish_reason: 'length', message: { content: '{"a"' } }] })), 'TRUNCATED:false');
  assert.equal(await kind(() => json(completion('not json'))), 'BAD_JSON:false');
  assert.equal(await kind(() => json({}, 429)), 'HTTP:true');
  assert.equal(await kind(() => json({ error: 'x sk-secret' }, 400)), 'HTTP:false');
  assert.equal(await kind(() => { throw new Error('ECONNRESET'); }), 'NETWORK:true');
  const hang: Handler = (_u, init) => new Promise<Response>((_res, rej) => init.signal!.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))));
  assert.equal(await kind(hang), 'TIMEOUT:true');
  assert.equal((await mk(() => json(completion('{"ok":true}'))).healthCheck()).ok, true);
  assert.deepEqual(await mk(() => json({}, 401)).healthCheck(), { ok: false, reason: 'HTTP:401' });
  assert.throws(() => new OpenAICompatibleProvider({ baseUrl: '', model: 'm' }));
});

test('AI factory picks the provider from the environment', () => {
  assert.equal(createAiFromEnv({ AI_PROVIDER: 'openai-compatible' }), null);
  assert.equal(createAiFromEnv({ AI_PROVIDER: 'openai-compatible', AI_BASE_URL: 'http://localhost:11434/v1' }), null); // no model: refuse to guess
  assert.ok(createAiFromEnv({ AI_PROVIDER: 'openai-compatible', AI_BASE_URL: 'http://localhost:11434/v1', AI_MODEL: 'qwen3', AI_FALLBACK_MODEL: 'llama3' }));
  assert.equal(createAiFromEnv({ ANTHROPIC_API_KEY: 'k' }) !== null, true);
  assert.equal(createAiFromEnv({ AI_BASE_URL: 'http://x/v1', AI_MODEL: 'm' }), null); // default provider is anthropic and has no key
});

const page1 = {
  data: [
    { id: '1', name: 'order_update', language: 'ar', status: 'approved', category: 'utility', components: [{ type: 'HEADER', format: 'TEXT', text: 'تحديث' }, { type: 'BODY', text: 'طلبك {{1}} جاهز في {{2}}' }] },
    { name: 'promo', language: 'ar', status: 'PENDING', category: 'MARKETING', components: [{ type: 'BODY', text: 'عرض خاص' }] },
    { name: '', language: 'ar', status: 'APPROVED' }, 5,
  ],
  paging: { cursors: { after: 'CUR1' }, next: 'https://graph.facebook.com/next' },
};
const page2 = { data: [{ id: '3', name: 'otp_code', language: 'en_US', status: 'APPROVED', category: 'AUTHENTICATION', components: [{ type: 'BODY', text: 'Code {{1}}' }] }], paging: { cursors: { after: 'CUR2' } } };

test('template list parsing: status/category normalized, body params counted, junk skipped, cursor only when another page exists', () => {
  const p = parseTemplateList(page1);
  assert.deepEqual(p.templates.map((t) => [t.name, t.status, t.category, t.bodyParamCount]), [['order_update', 'APPROVED', 'UTILITY', 2], ['promo', 'PENDING', 'MARKETING', 0]]);
  assert.equal(p.after, 'CUR1');
  assert.equal(parseTemplateList(page2).after, null);
  assert.deepEqual(parseTemplateList('garbage'), { templates: [], after: null });
});

test('GraphClient.listTemplates paginates with the cursor and uses the bearer header', async () => {
  const seen: URL[] = [];
  const fetchImpl = (async (url: URL, init: RequestInit) => { seen.push(url); assert.equal((init.headers as Record<string, string>)['authorization'], 'Bearer TOK'); return json(url.searchParams.get('after') === 'CUR1' ? page2 : page1); }) as unknown as typeof fetch;
  const all = await new GraphClient({ version: 'v26.0', appId: 'A', appSecret: 'S', fetchImpl }).listTemplates('W1', 'TOK');
  assert.deepEqual(all.map((t) => t.name), ['order_update', 'promo', 'otp_code']);
  assert.deepEqual([seen.length, seen[0]!.pathname, seen[0]!.searchParams.get('limit'), seen[1]!.searchParams.get('after')], [2, '/v26.0/W1/message_templates', '100', 'CUR1']);
});

const NOW = new Date('2026-11-23T10:00:00Z');
class MemRepo implements OutboundRepo {
  rows = new Map<string, OutboundRecord>(); n = 0;
  ctx: SendContext = { connection: { status: 'ACTIVE', isCoexistence: true, phoneNumberId: 'PN1', accessToken: 'T' }, recipient: { identity: { phone: '966512345678', bsuid: null, parentBsuid: null, username: null, displayName: null }, isBlocked: false, marketingOptIn: 'UNKNOWN', lastCustomerInboundAt: new Date(NOW.getTime() - 30 * 3600_000) }, tenantOutboundEnabled: true, preferBsuid: false, sentLastSecond: 0 };
  async create(r: NewOutbound) { const id = `ob-${++this.n}`; this.rows.set(id, { ...r, id, approvedBy: null, approvedContentSha256: null, attempts: 0, nextAttemptAt: null, providerMessageId: null, lastErrorCode: null }); return { id, duplicate: false }; }
  async get(id: string) { return this.rows.get(id) ?? null; }
  async update(id: string, p: OutboundPatch) { Object.assign(this.rows.get(id)!, p); }
  async context() { return this.ctx; }
}

test('template registry: sync + lookup + outbound validation (unknown, param count, registry beats the caller, only APPROVED sends)', async () => {
  const infos: TemplateInfo[] = [...parseTemplateList(page1).templates, ...parseTemplateList(page2).templates];
  const trepo = new MemoryTemplateRepo();
  assert.deepEqual(await syncTemplates({ graph: { listTemplates: async () => infos }, repo: trepo }, { connectionId: 'C1', wabaId: 'W', token: 'T' }), { fetched: 3, upserted: 3, removed: 0 });
  assert.deepEqual(await syncTemplates({ graph: { listTemplates: async () => infos.slice(0, 1) }, repo: trepo }, { connectionId: 'C1', wabaId: 'W', token: 'T' }), { fetched: 1, upserted: 1, removed: 2 });
  await syncTemplates({ graph: { listTemplates: async () => infos }, repo: trepo }, { connectionId: 'C1', wabaId: 'W', token: 'T' });
  const lookup = templateLookupFrom(trepo);
  assert.deepEqual(await lookup('C1', { kind: 'TEMPLATE', name: 'order_update', language: 'ar', bodyParams: [] }), { approved: true, category: 'UTILITY', bodyParamCount: 2 });
  assert.equal(await lookup('C1', { kind: 'TEMPLATE', name: 'nope', language: 'ar', bodyParams: [] }), null);

  const repo = new MemRepo();
  const sent: Record<string, unknown>[] = [];
  const graph = { async sendMessage(_pn: string, _t: string, payload: Record<string, unknown>) { sent.push(payload); return { messageId: 'wamid.T1' }; } };
  const base = { tenantId: 'T1', connectionId: 'C1', conversationId: 'V1', contactId: 'K1', origin: 'HUMAN' as const, createdBy: 'U1' };
  const ask = (name: string, params: string[], key: string, claim = false) => requestOutbound({ repo, clock: () => NOW, templateLookup: lookup }, { ...base, idempotencyKey: key, content: { kind: 'TEMPLATE', name, language: 'ar', bodyParams: params }, templateApproved: claim, templateCategory: 'UTILITY' });
  assert.deepEqual(await ask('nope', [], 'key-unknown-1'), { ok: false, errors: ['TEMPLATE_UNKNOWN'] });
  assert.deepEqual(await ask('order_update', ['A-1'], 'key-params-1'), { ok: false, errors: ['TEMPLATE_PARAM_COUNT:2'] });
  const pending = await ask('promo', [], 'key-pending-1', true); // caller CLAIMS approval; the registry says PENDING
  assert.ok(pending.ok);
  const d1 = await dispatchOutbound({ repo, graph, clock: () => NOW }, pending.ok ? pending.id : '');
  assert.deepEqual([d1.status, sent.length, repo.rows.get('ob-1')!.templateApproved], ['FAILED', 0, false]);
  const good = await ask('order_update', ['A-100', 'الرياض'], 'key-good-0001');
  assert.ok(good.ok && good.status === 'APPROVED');
  assert.deepEqual(await dispatchOutbound({ repo, graph, clock: () => NOW }, good.ok ? good.id : ''), { status: 'SENT', providerMessageId: 'wamid.T1' }); // window is closed (30h): only the approved template goes out
  assert.deepEqual((sent[0]!['template'] as { components: unknown[] }).components, [{ type: 'body', parameters: [{ type: 'text', text: 'A-100' }, { type: 'text', text: 'الرياض' }] }]);
  assert.equal(repo.rows.get('ob-2')!.templateCategory, 'UTILITY');
});

test('CSV reports: Arabic headers, BOM, formula injection neutralized, ISO dates', () => {
  const c = cardsCsv([{ createdAt: NOW, priority: 'HIGH', status: 'NEW', intent: 'LAPTOP', contact: '966••••••678', text: '=cmd|calc', handledAt: null }]);
  assert.ok(c.startsWith('\uFEFFالتاريخ,الأولوية,الحالة,النية,جهة الاتصال,النص,وقت المعالجة\r\n'));
  assert.match(c, /2026-11-23T10:00:00\.000Z,HIGH,NEW,LAPTOP,966••••••678,'=cmd\|calc,\r\n$/);
  const m = messagesCsv([{ at: NOW, direction: 'INBOUND', origin: 'HISTORY_SYNC', type: 'text', contact: 'x', text: '+1+1', delivery: null, historical: true }]);
  assert.match(m, /'\+1\+1,,نعم\r\n$/);
});

test('user administration guards: nobody locks themselves out; the last active admin is protected', () => {
  const base = { actorId: 'A', targetId: 'B', targetRole: 'OPERATOR' as const, targetActive: true, action: 'DEACTIVATE' as const, activeAdmins: 1 };
  const r = (o: Partial<Parameters<typeof checkUserChange>[0]>) => { const x = checkUserChange({ ...base, ...o }); return x.ok ? 'OK' : x.reason; };
  assert.equal(r({}), 'OK');
  assert.equal(r({ targetId: 'A', targetRole: 'ADMIN', activeAdmins: 2 }), 'SELF_DEACTIVATION');
  assert.equal(r({ targetRole: 'ADMIN', activeAdmins: 1 }), 'LAST_ADMIN');
  assert.equal(r({ targetRole: 'ADMIN', activeAdmins: 2 }), 'OK');
  assert.equal(r({ action: 'CHANGE_ROLE', targetRole: 'ADMIN', newRole: 'OPERATOR', activeAdmins: 1 }), 'LAST_ADMIN');
  assert.equal(r({ action: 'CHANGE_ROLE', targetRole: 'ADMIN', newRole: 'OPERATOR', activeAdmins: 2 }), 'OK');
  assert.equal(r({ action: 'CHANGE_ROLE', targetId: 'A', targetRole: 'ADMIN', newRole: 'VIEWER', activeAdmins: 3 }), 'SELF_DEMOTION');
  assert.equal(r({ action: 'CHANGE_ROLE', targetId: 'A', targetRole: 'ADMIN', newRole: 'ADMIN', activeAdmins: 1 }), 'OK');
  assert.equal(r({ action: 'RESET_PASSWORD', targetActive: false }), 'TARGET_INACTIVE');
  assert.equal(r({ action: 'DEACTIVATE', targetActive: false }), 'OK');
});

test('temporary passwords: strong, readable (no look-alikes), unique, accepted by the hasher', async () => {
  const set = new Set(Array.from({ length: 60 }, () => generatePassword()));
  assert.equal(set.size, 60);
  for (const p of set) { assert.equal(p.length, 16); assert.match(p, /[A-Z]/); assert.match(p, /[a-z]/); assert.match(p, /[2-9]/); assert.doesNotMatch(p, /[0O1lI]/); }
  assert.equal(generatePassword(4).length, 12); // never below the policy minimum
  assert.match(await hashPassword(generatePassword(), { N: 2 ** 12, r: 8, p: 1 }), /^scrypt\$/);
});

test('golden Arabic/English set: every intent ≥ 0.9 precision AND recall; documented limitations stay tracked (ratchet)', () => {
  const g = JSON.parse(readFileSync(new URL('../evals/golden-ar.json', import.meta.url), 'utf8'));
  const r = evaluateGolden(g.rules, g.cases);
  for (const s of r.rules) assert.ok(s.precision >= 0.9 && s.recall >= 0.9, JSON.stringify(s));
  assert.deepEqual(r.failures.filter((f) => !f.knownLimit), []);
  const failing = new Set(r.failures.filter((f) => f.knownLimit).map((f) => f.text));
  for (const c of g.cases.filter((x: { knownLimit?: string }) => x.knownLimit)) assert.ok(failing.has(c.text), `improved! remove knownLimit from: ${c.text}`);
  assert.ok(r.gated >= 40 && r.rules.length === 4);
});
