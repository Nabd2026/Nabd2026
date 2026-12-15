import test from 'node:test';
import assert from 'node:assert/strict';
import { isTrustedMetaOrigin, parseEmbeddedSignupMessage, qrGate, QR_NOT_AVAILABLE_MESSAGE_AR, type SignupFinish } from '../src/meta/embedded-signup.ts';

const msg = (event: string, data: object) => JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event, data, version: '5' });

test('origin allow-list is exact (no suffix tricks)', () => {
  assert.equal(isTrustedMetaOrigin('https://www.facebook.com'), true);
  assert.equal(isTrustedMetaOrigin('https://business.facebook.com'), true);
  assert.equal(isTrustedMetaOrigin('https://www.facebook.com.evil.example'), false);
  assert.equal(isTrustedMetaOrigin('http://www.facebook.com'), false);
  assert.equal(isTrustedMetaOrigin('https://evil.example'), false);
});

test('v5 coexistence finish: messaging_account_ids (single) + is_on_biz_app → QR gate passes', () => {
  const r = parseEmbeddedSignupMessage(msg('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', { messaging_account_ids: ['WABA9'], phone_number_id: 'PN9', business_id: 'B1', is_on_biz_app: true }));
  assert.equal(r.kind, 'FINISH');
  const f = r as SignupFinish;
  assert.deepEqual([f.wabaId, f.phoneNumberId, f.businessId, f.coexistence], ['WABA9', 'PN9', 'B1', true]);
  assert.deepEqual(qrGate(f), { ok: true });
});

test('is_on_biz_app alone also marks coexistence (event name FINISH)', () => {
  const r = parseEmbeddedSignupMessage(msg('FINISH', { waba_id: 'W1', phone_number_id: 'P1', is_on_biz_app: true }));
  assert.equal(r.kind === 'FINISH' && r.coexistence, true);
});

test('plain OTP completion is NOT QR: gate returns OFFICIAL_QR_NOT_AVAILABLE with the Arabic message', () => {
  const r = parseEmbeddedSignupMessage(msg('FINISH', { waba_id: 'W1', phone_number_id: 'P1', business_id: 'B1', is_on_biz_app: false }));
  assert.equal(r.kind, 'FINISH');
  const gate = qrGate(r as SignupFinish);
  assert.deepEqual(gate, { ok: false, status: 'OFFICIAL_QR_NOT_AVAILABLE', reason: QR_NOT_AVAILABLE_MESSAGE_AR });
});

test('multiple messaging accounts → AMBIGUOUS (user must choose); none → ERROR', () => {
  assert.deepEqual(parseEmbeddedSignupMessage(msg('FINISH', { messaging_account_ids: ['A', 'B'] })), { kind: 'AMBIGUOUS', reason: 'MULTIPLE_MESSAGING_ACCOUNTS', ids: ['A', 'B'] });
  assert.equal(parseEmbeddedSignupMessage(msg('FINISH', {})).kind, 'ERROR');
});

test('cancel vs error vs ignored', () => {
  assert.deepEqual(parseEmbeddedSignupMessage(msg('CANCEL', { current_step: 'PHONE_NUMBER_SETUP' })), { kind: 'CANCEL', step: 'PHONE_NUMBER_SETUP' });
  const e = parseEmbeddedSignupMessage(msg('CANCEL', { error_message: 'boom', error_id: '42', session_id: 's' }));
  assert.deepEqual(e, { kind: 'ERROR', errorId: '42', message: 'boom', sessionId: 's' });
  assert.equal(parseEmbeddedSignupMessage('not json').kind, 'IGNORED');
  assert.equal(parseEmbeddedSignupMessage(JSON.stringify({ type: 'OTHER' })).kind, 'IGNORED');
  assert.equal(parseEmbeddedSignupMessage('x'.repeat(30_000)).kind, 'IGNORED');
  assert.equal(parseEmbeddedSignupMessage(undefined).kind, 'IGNORED');
});
