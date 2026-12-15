import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverWebhook, signWebhook, verifyWebhookSignature } from '../src/index.ts';

const pub = async () => ['93.184.216.34'];
const ep = { url: 'https://hooks.example.com/nabd', secret: 'whsec_test' };
const ev = { id: 'evt_1', type: 'card.created', data: { cardId: 'c1', priority: 'HIGH' } };
type Call = { url: string; init: RequestInit };
const mk = (status: number | Error, calls: Call[] = []) => ((async (url: unknown, init?: RequestInit) => { calls.push({ url: String(url), init: init ?? {} }); if (status instanceof Error) throw status; return new Response('ignored', { status }); }) as unknown as typeof fetch);

test('signature: round-trip, tamper, wrong secret, replay window', () => {
  const body = '{"a":1}';
  const h = signWebhook('s', 1_700_000_000, body);
  assert.match(h, /^t=1700000000,v1=[a-f0-9]{64}$/);
  assert.equal(verifyWebhookSignature('s', h, body, 1_700_000_100), true);
  assert.equal(verifyWebhookSignature('s', h, body + ' ', 1_700_000_100), false);
  assert.equal(verifyWebhookSignature('other', h, body, 1_700_000_100), false);
  assert.equal(verifyWebhookSignature('s', h, body, 1_700_000_000 + 301), false); // replay outside tolerance
  for (const junk of [undefined, '', 't=1', 'v1=abc', 't=x,v1=' + 'a'.repeat(64)]) assert.equal(verifyWebhookSignature('s', junk, body, 1_700_000_000), false);
});

test('delivery: signed POST, no redirects, event id header, minimal body', async () => {
  const calls: Call[] = [];
  const r = await deliverWebhook(ep, ev, { resolve: pub, fetchImpl: mk(200, calls), now: () => 1_700_000_000_000 });
  assert.deepEqual(r, { ok: true, status: 200 });
  const c = calls[0]!;
  const h = c.init.headers as Record<string, string>;
  assert.equal(c.init.redirect, 'manual');
  assert.equal(h['x-nabd-event-id'], 'evt_1');
  assert.equal(verifyWebhookSignature('whsec_test', h['x-nabd-signature'], String(c.init.body), 1_700_000_000), true);
  assert.deepEqual(JSON.parse(String(c.init.body)), { id: 'evt_1', type: 'card.created', created: 1_700_000_000, data: { cardId: 'c1', priority: 'HIGH' } });
});

test('delivery: SSRF is re-checked every time; redirects/4xx are final; 429/5xx/network/timeout are retryable', async () => {
  const calls: Call[] = [];
  assert.deepEqual(await deliverWebhook(ep, ev, { resolve: async () => ['10.0.0.5'], fetchImpl: mk(200, calls) }), { ok: false, retryable: false, reason: 'SSRF' });
  assert.deepEqual(await deliverWebhook({ ...ep, url: 'http://hooks.example.com' }, ev, { resolve: pub, fetchImpl: mk(200, calls) }), { ok: false, retryable: false, reason: 'SSRF' });
  assert.equal(calls.length, 0); // never connected
  const run = (s: number | Error) => deliverWebhook(ep, ev, { resolve: pub, fetchImpl: mk(s) });
  assert.deepEqual(await run(302), { ok: false, retryable: false, reason: 'REDIRECT', status: 302 });
  assert.deepEqual(await run(404), { ok: false, retryable: false, reason: 'HTTP_4XX', status: 404 });
  assert.deepEqual(await run(429), { ok: false, retryable: true, reason: 'HTTP_429', status: 429 });
  assert.deepEqual(await run(503), { ok: false, retryable: true, reason: 'HTTP_5XX', status: 503 });
  assert.deepEqual(await run(new Error('ECONNRESET')), { ok: false, retryable: true, reason: 'NETWORK' });
  const hang = ((async (_u: unknown, init?: RequestInit) => new Promise((_res, rej) => init!.signal!.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))))) as unknown as typeof fetch);
  assert.deepEqual(await deliverWebhook(ep, ev, { resolve: pub, fetchImpl: hang, timeoutMs: 20 }), { ok: false, retryable: true, reason: 'TIMEOUT' });
});
