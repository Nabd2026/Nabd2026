import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyMetaSignature, verifyWebhookChallenge } from '../src/meta/signature.ts';

const sign = (body: string | Buffer, secret: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
const body = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');

test('signature: accepts a correct HMAC over the raw bytes', () => {
  assert.equal(verifyMetaSignature(body, sign(body, 's3cret'), 's3cret'), true);
});

test('signature: rejects wrong secret, tampered body, missing/malformed header, empty body', () => {
  assert.equal(verifyMetaSignature(body, sign(body, 'other'), 's3cret'), false);
  assert.equal(verifyMetaSignature(Buffer.from(body.toString() + ' '), sign(body, 's3cret'), 's3cret'), false);
  assert.equal(verifyMetaSignature(body, undefined, 's3cret'), false);
  assert.equal(verifyMetaSignature(body, null, 's3cret'), false);
  assert.equal(verifyMetaSignature(body, 'sha1=' + 'a'.repeat(40), 's3cret'), false);
  assert.equal(verifyMetaSignature(body, 'sha256=zzzz', 's3cret'), false);
  assert.equal(verifyMetaSignature(body, 'sha256=' + 'a'.repeat(63), 's3cret'), false);
  assert.equal(verifyMetaSignature(Buffer.alloc(0), sign(Buffer.alloc(0), 's3cret'), 's3cret'), false);
  assert.equal(verifyMetaSignature(body, sign(body, ''), ''), false);
  assert.equal(verifyMetaSignature(body, sign(body, 's3cret'), []), false);
});

test('signature: accepts upper-case hex and supports secret rotation (current + previous)', () => {
  const header = sign(body, 'old-secret');
  assert.equal(verifyMetaSignature(body, header.replace('sha256=', 'sha256=').toUpperCase().replace('SHA256=', 'sha256='), 'old-secret'), true);
  assert.equal(verifyMetaSignature(body, header, ['new-secret', 'old-secret']), true);
  assert.equal(verifyMetaSignature(body, header, ['new-secret']), false);
});

test('signature: verifies bytes, not re-serialized JSON (key order / whitespace matter)', () => {
  const a = Buffer.from('{"a":1,"b":2}');
  const b = Buffer.from('{"b":2,"a":1}');
  assert.equal(verifyMetaSignature(b, sign(a, 'k'), 'k'), false);
});

test('challenge: returns hub.challenge only for subscribe + correct token', () => {
  const ok = verifyWebhookChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'tok', 'hub.challenge': '1158201444' }, 'tok');
  assert.deepEqual(ok, { ok: true, challenge: '1158201444' });
  assert.deepEqual(verifyWebhookChallenge({ 'hub.mode': 'unsubscribe', 'hub.verify_token': 'tok', 'hub.challenge': '1' }, 'tok'), { ok: false, reason: 'BAD_MODE' });
  assert.deepEqual(verifyWebhookChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1' }, 'tok'), { ok: false, reason: 'BAD_TOKEN' });
  assert.deepEqual(verifyWebhookChallenge({ 'hub.mode': 'subscribe', 'hub.challenge': '1' }, 'tok'), { ok: false, reason: 'BAD_TOKEN' });
  assert.deepEqual(verifyWebhookChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'tok', 'hub.challenge': '<script>' }, 'tok'), { ok: false, reason: 'BAD_CHALLENGE' });
  assert.deepEqual(verifyWebhookChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'tok', 'hub.challenge': '1' }, ''), { ok: false, reason: 'BAD_TOKEN' });
  assert.equal(verifyWebhookChallenge({ 'hub.mode': ['subscribe'], 'hub.verify_token': ['tok'], 'hub.challenge': ['77'] }, 'tok').ok, true);
});
