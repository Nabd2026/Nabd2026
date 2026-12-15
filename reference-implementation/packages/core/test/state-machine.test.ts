import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ActivationBlockedError, CONNECTION_STATUSES, InvalidTransitionError, applyTransition, canTransition, evaluateActivation,
  initialStatusFor, type ActivationEvidence,
} from '../src/connection/state-machine.ts';
import { classifyMetaError } from '../src/meta/errors.ts';

const now = new Date('2026-11-23T10:00:00Z');
const full: ActivationEvidence = {
  accountType: 'WHATSAPP_BUSINESS_APP_COEXISTENCE', strictQr: true, authorized: true, qrGate: 'PASSED', phoneNumberKnown: true,
  webhookVerified: true, webhookSubscribed: true, apiCheckOkAt: new Date('2026-11-23T09:58:00Z'), firstEventOrOfficialVerificationAt: new Date('2026-11-23T09:59:00Z'),
};

test('happy path to ACTIVE requires every step in order', () => {
  const path = ['DRAFT', 'EMBEDDED_SIGNUP_STARTED', 'META_AUTHORIZED', 'COEXISTENCE_PENDING', 'QR_DISPLAYED_BY_META', 'QR_CONFIRMED', 'WEBHOOK_SUBSCRIBED', 'VERIFYING'] as const;
  for (let i = 0; i < path.length - 1; i++) assert.equal(canTransition(path[i]!, path[i + 1]!), true, `${path[i]} -> ${path[i + 1]}`);
  assert.equal(applyTransition('VERIFYING', 'ACTIVE', { data: full, now }), 'ACTIVE');
});

test('QR_CONFIRMED can never jump straight to ACTIVE', () => {
  assert.equal(canTransition('QR_CONFIRMED', 'ACTIVE'), false);
  assert.throws(() => applyTransition('QR_CONFIRMED', 'ACTIVE', { data: full, now }), InvalidTransitionError);
});

test('ACTIVE is blocked without evidence, with stale API check, or when the QR gate failed', () => {
  assert.throws(() => applyTransition('VERIFYING', 'ACTIVE'), ActivationBlockedError);
  const stale = evaluateActivation({ ...full, apiCheckOkAt: new Date('2026-11-23T08:00:00Z') }, now);
  assert.deepEqual(stale, { ok: false, missing: ['API_CHECK_MISSING_OR_STALE'] });
  const noQr = evaluateActivation({ ...full, qrGate: 'FAILED' }, now);
  assert.deepEqual(noQr, { ok: false, missing: ['QR_GATE_NOT_PASSED'] });
  const none = evaluateActivation({ ...full, authorized: false, webhookVerified: false, webhookSubscribed: false, firstEventOrOfficialVerificationAt: null }, now);
  assert.equal(none.ok, false);
  assert.deepEqual(!none.ok && none.missing, ['NOT_AUTHORIZED', 'WEBHOOK_NOT_VERIFIED', 'WEBHOOK_NOT_SUBSCRIBED', 'NO_EVENT_EVIDENCE']);
});

test('strict QR also applies to WHATSAPP_BUSINESS_PLATFORM; relaxed mode does not require it', () => {
  const platform = { ...full, accountType: 'WHATSAPP_BUSINESS_PLATFORM' as const, qrGate: 'NOT_APPLICABLE' as const };
  assert.equal(evaluateActivation({ ...platform, strictQr: true }, now).ok, false);
  assert.equal(evaluateActivation({ ...platform, strictQr: false }, now).ok, true);
});

test('personal Messenger is born UNSUPPORTED and can never transition or activate', () => {
  assert.equal(initialStatusFor('WHATSAPP_MESSENGER_PERSONAL'), 'UNSUPPORTED_OFFICIAL_INTEGRATION');
  for (const to of CONNECTION_STATUSES) assert.equal(canTransition('UNSUPPORTED_OFFICIAL_INTEGRATION', to), false);
  const ev = evaluateActivation({ ...full, accountType: 'WHATSAPP_MESSENGER_PERSONAL' }, now);
  assert.equal(!ev.ok && ev.missing.includes('UNSUPPORTED_ACCOUNT_TYPE'), true);
});

test('linked-device QR has its own pairing lifecycle and cannot satisfy Meta activation', () => {
  assert.equal(initialStatusFor('WHATSAPP_LINKED_DEVICE'), 'LINKED_DEVICE_CONNECTING');
  assert.equal(canTransition('LINKED_DEVICE_CONNECTING', 'LINKED_DEVICE_QR_PENDING'), true);
  assert.equal(canTransition('LINKED_DEVICE_QR_PENDING', 'LINKED_DEVICE_CONNECTED'), true);
  assert.equal(canTransition('LINKED_DEVICE_CONNECTED', 'DEGRADED'), true);
  assert.equal(canTransition('LINKED_DEVICE_CONNECTED', 'DISCONNECTED'), true);
  assert.equal(canTransition('LINKED_DEVICE_CONNECTED', 'ACTIVE'), false);
  const evidence = evaluateActivation({ ...full, accountType: 'WHATSAPP_LINKED_DEVICE' }, now);
  assert.equal(!evidence.ok && evidence.missing.includes('UNSUPPORTED_ACCOUNT_TYPE'), true);
});

test('terminal outcomes are really terminal; offboarding/reconnect lifecycle is modelled', () => {
  for (const s of ['NOT_ELIGIBLE', 'OFFICIAL_QR_NOT_AVAILABLE', 'CANCELLED', 'EXPIRED', 'DISCONNECTED'] as const) {
    for (const to of CONNECTION_STATUSES) assert.equal(canTransition(s, to), false, `${s} -> ${to}`);
  }
  assert.equal(canTransition('ACTIVE', 'OFFBOARDED'), true);
  assert.equal(canTransition('OFFBOARDED', 'RECONNECT_PENDING'), true);
  assert.equal(canTransition('RECONNECT_PENDING', 'VERIFYING'), true);
  assert.equal(canTransition('REAUTH_REQUIRED', 'EMBEDDED_SIGNUP_STARTED'), true);
});

test('meta error classification drives retry decisions', () => {
  assert.deepEqual(classifyMetaError({ code: 130429 }), { category: 'RATE_LIMIT', retryable: true });
  assert.deepEqual(classifyMetaError({ code: 190 }), { category: 'REAUTH', retryable: false });
  assert.deepEqual(classifyMetaError({ code: 131047 }), { category: 'WINDOW_CLOSED', retryable: false });
  assert.deepEqual(classifyMetaError({ code: 132012 }), { category: 'INVALID_REQUEST', retryable: false });
  assert.deepEqual(classifyMetaError({ httpStatus: 503 }), { category: 'TRANSIENT', retryable: true });
  assert.deepEqual(classifyMetaError({ networkError: true }), { category: 'TRANSIENT', retryable: true });
  assert.deepEqual(classifyMetaError({ httpStatus: 429 }), { category: 'RATE_LIMIT', retryable: true });
  assert.deepEqual(classifyMetaError({ httpStatus: 403 }), { category: 'POLICY', retryable: false });
});
