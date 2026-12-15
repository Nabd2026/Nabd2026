import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIdentity, identityKeys, looksLikeBsuid, maskIdentity, maskPhone, normalizePhone } from '../src/meta/identity.ts';

test('bsuid detection', () => {
  assert.equal(looksLikeBsuid('US.13491208655302741918'), true);
  assert.equal(looksLikeBsuid('BR.1A2B3C4D5E6F7G8H9I0J1K2L3M4N5O6P7Q8R9S0T'), true);
  assert.equal(looksLikeBsuid('966512345678'), false);
  assert.equal(looksLikeBsuid('us.123'), false);
  assert.equal(looksLikeBsuid(undefined), false);
});

test('phone normalization', () => {
  assert.equal(normalizePhone('+966 51 234 5678'), '966512345678');
  assert.equal(normalizePhone('(1) 650-555-1234'), '16505551234');
  assert.equal(normalizePhone('US.123'), null);
  assert.equal(normalizePhone('12'), null);
});

test('identity: phone-only, bsuid-only (username user), and both', () => {
  const phoneOnly = buildIdentity({ id: '966512345678', contact: { wa_id: '966512345678', profile: { name: 'سارة' } } });
  assert.deepEqual([phoneOnly.phone, phoneOnly.bsuid, phoneOnly.displayName], ['966512345678', null, 'سارة']);

  const usernameOnly = buildIdentity({ id: undefined, userId: 'US.13491208655302741918', contact: { user_id: 'US.13491208655302741918', profile: { name: 'N', username: 'nehemiah.babel' } } });
  assert.deepEqual([usernameOnly.phone, usernameOnly.bsuid, usernameOnly.username], [null, 'US.13491208655302741918', 'nehemiah.babel']);

  const fromIsBsuid = buildIdentity({ id: 'BR.AAA111', contact: { wa_id: 'BR.AAA111' } });
  assert.deepEqual([fromIsBsuid.phone, fromIsBsuid.bsuid], [null, 'BR.AAA111']);

  const both = buildIdentity({ id: '16505551234', userId: 'US.13491208655302741918', parentUserId: 'US.PARENT1', contact: { wa_id: '16505551234' } });
  assert.deepEqual([both.phone, both.bsuid, both.parentBsuid], ['16505551234', 'US.13491208655302741918', 'US.PARENT1']);
  assert.deepEqual(identityKeys(both), ['bsuid:US.13491208655302741918', 'phone:16505551234']);
});

test('masking never reveals the middle of identifiers', () => {
  assert.equal(maskPhone('966512345678'), '966••••••678');
  assert.equal(maskPhone(null), '—');
  assert.equal(maskIdentity({ phone: null, bsuid: 'US.13491208655302741918', parentBsuid: null, username: null, displayName: null }), 'US.1•••918');
});
