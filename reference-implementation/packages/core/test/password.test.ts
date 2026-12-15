import test from 'node:test';
import assert from 'node:assert/strict';
import { PASSWORD_MAX, SCRYPT_PARAMS, hashPassword, verifyPassword } from '../src/security/password.ts';

const fast = { N: 2 ** 12, r: 8, p: 1 };

test('password: round-trip (Arabic), wrong password, unique salts, parameters embedded', async () => {
  const h = await hashPassword('كلمة-سر-قوية-123', SCRYPT_PARAMS);
  assert.match(h, /^scrypt\$32768\$8\$3\$/);
  assert.deepEqual(await verifyPassword('كلمة-سر-قوية-123', h), { ok: true, needsRehash: false });
  assert.deepEqual(await verifyPassword('كلمة-سر-قوية-124', h), { ok: false, needsRehash: false });
  assert.notEqual(h, await hashPassword('كلمة-سر-قوية-123', SCRYPT_PARAMS));
});

test('password: weaker stored parameters are flagged for transparent re-hash; policy limits; malformed input never throws', async () => {
  const weak = await hashPassword('correct horse battery', fast);
  assert.deepEqual(await verifyPassword('correct horse battery', weak), { ok: true, needsRehash: true });
  await assert.rejects(hashPassword('short'), /TOO_SHORT/);
  await assert.rejects(hashPassword('x'.repeat(PASSWORD_MAX + 1)), /TOO_LONG/);
  for (const junk of ['', 'plain', 'scrypt$1$2', 'scrypt$0$8$1$aa$bb', 'scrypt$99999999$8$1$aa$bb', 'argon2id$x$y']) assert.deepEqual(await verifyPassword('whatever-long-pw', junk), { ok: false, needsRehash: false });
  assert.equal((await verifyPassword('x'.repeat(PASSWORD_MAX + 1), weak)).ok, false);
});
