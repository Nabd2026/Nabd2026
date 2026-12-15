import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Envelope encryption for secrets at rest (Meta access tokens, AI API keys, webhook secrets).
 * Per-secret random DEK (AES-256-GCM) wrapped by a KEK from the keyring. The KEK id is stored in the envelope,
 * so keys rotate without downtime: add the new KEK, make it current, `rewrapEnvelope` lazily, then retire the old KEK.
 * AAD binds each ciphertext to its context (tenant/connection/field): a ciphertext copied elsewhere will not decrypt.
 */
export type Keyring = { currentKid: string; keys: Record<string, Buffer> };
type Sealed = { iv: string; ct: string; tag: string };
export type Envelope = { v: 1; kid: string; dek: Sealed; data: Sealed };

const enc = (b: Buffer): string => b.toString('base64url');
const dec = (s: string): Buffer => Buffer.from(s, 'base64url');

function seal(key: Buffer, plaintext: Buffer, aad: string): Sealed {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return { iv: enc(iv), ct: enc(ct), tag: enc(c.getAuthTag()) };
}

function open(key: Buffer, s: Sealed, aad: string): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, dec(s.iv));
  d.setAAD(Buffer.from(aad, 'utf8'));
  d.setAuthTag(dec(s.tag));
  return Buffer.concat([d.update(dec(s.ct)), d.final()]);
}

function kek(kr: Keyring, kid: string): Buffer {
  const k = kr.keys[kid];
  if (!k) throw new Error(`UNKNOWN_KEY_ID:${kid}`);
  return k;
}

export function encryptSecret(plaintext: string, kr: Keyring, aad: string): Envelope {
  const dek = randomBytes(32);
  return { v: 1, kid: kr.currentKid, dek: seal(kek(kr, kr.currentKid), dek, `dek:${kr.currentKid}`), data: seal(dek, Buffer.from(plaintext, 'utf8'), aad) };
}

export function decryptSecret(env: Envelope, kr: Keyring, aad: string): string {
  const dek = open(kek(kr, env.kid), env.dek, `dek:${env.kid}`);
  return open(dek, env.data, aad).toString('utf8');
}

/** Re-wraps ONLY the DEK under the current KEK (the data ciphertext is untouched). */
export function rewrapEnvelope(env: Envelope, kr: Keyring): Envelope {
  if (env.kid === kr.currentKid) return env;
  const dek = open(kek(kr, env.kid), env.dek, `dek:${env.kid}`);
  return { ...env, kid: kr.currentKid, dek: seal(kek(kr, kr.currentKid), dek, `dek:${kr.currentKid}`) };
}

/** ENCRYPTION_KEYS="2026-11:<base64 32 bytes>,2026-05:<base64>"  ENCRYPTION_KEY_CURRENT="2026-11". Errors never echo key material. */
export function parseKeyringFromEnv(env: Record<string, string | undefined>): Keyring {
  const raw = env['ENCRYPTION_KEYS'];
  const current = env['ENCRYPTION_KEY_CURRENT'];
  if (!raw || !current) throw new Error('ENCRYPTION_KEYS and ENCRYPTION_KEY_CURRENT are required');
  const keys: Record<string, Buffer> = {};
  for (const part of raw.split(',')) {
    const i = part.indexOf(':');
    const kid = i > 0 ? part.slice(0, i).trim() : '';
    if (!/^[A-Za-z0-9_.-]{1,32}$/.test(kid)) throw new Error('Invalid key id in ENCRYPTION_KEYS');
    const key = Buffer.from(part.slice(i + 1).trim(), 'base64');
    if (key.length !== 32) throw new Error(`Key '${kid}' must be exactly 32 bytes (base64)`);
    keys[kid] = key;
  }
  if (!keys[current]) throw new Error('ENCRYPTION_KEY_CURRENT is not present in ENCRYPTION_KEYS');
  return { currentKid: current, keys };
}

export const generateKeyBase64 = (): string => randomBytes(32).toString('base64');
