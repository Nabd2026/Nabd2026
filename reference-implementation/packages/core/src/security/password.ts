import { randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';

type ScryptParams = { N: number; r: number; p: number };
/** OWASP-equivalent scrypt profile (32 MiB, p=3). Prefer Argon2id (e.g. @node-rs/argon2) where a native module is acceptable. */
export const SCRYPT_PARAMS: ScryptParams = { N: 2 ** 15, r: 8, p: 3 };
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256; // cap input length: hashing cost is a DoS vector

const derive = (pw: string, salt: Buffer, p: ScryptParams): Promise<Buffer> =>
  new Promise((res, rej) => scryptCb(pw.normalize('NFKC'), salt, 32, { N: p.N, r: p.r, p: p.p, maxmem: 256 * p.N * p.r }, (e, k) => (e ? rej(e) : res(k))));

export async function hashPassword(password: string, params: ScryptParams = SCRYPT_PARAMS): Promise<string> {
  if (password.length < PASSWORD_MIN) throw new Error('PASSWORD_TOO_SHORT');
  if (password.length > PASSWORD_MAX) throw new Error('PASSWORD_TOO_LONG');
  const salt = randomBytes(16);
  const key = await derive(password, salt, params);
  return `scrypt$${params.N}$${params.r}$${params.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/** Never throws on malformed input; `needsRehash` tells the login flow to upgrade weaker stored parameters transparently. */
export async function verifyPassword(password: string, stored: string): Promise<{ ok: boolean; needsRehash: boolean }> {
  const bad = { ok: false, needsRehash: false };
  const [alg, N, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !N || !r || !p || !salt || !hash || password.length > PASSWORD_MAX) return bad;
  const params = { N: Number(N), r: Number(r), p: Number(p) };
  if (![params.N, params.r, params.p].every((x) => Number.isInteger(x) && x > 0) || params.N > 2 ** 20) return bad;
  try {
    const expected = Buffer.from(hash, 'base64url');
    const got = await derive(password, Buffer.from(salt, 'base64url'), params);
    const ok = expected.length === got.length && timingSafeEqual(expected, got);
    return { ok, needsRehash: ok && (params.N < SCRYPT_PARAMS.N || params.r < SCRYPT_PARAMS.r || params.p < SCRYPT_PARAMS.p) };
  } catch { return bad; }
}

/** One-time temporary password (shown once to the admin). No look-alike characters; guaranteed upper + lower + digit. */
export function generatePassword(length = 16): string {
  const U = 'ABCDEFGHJKLMNPQRSTUVWXYZ', L = 'abcdefghijkmnpqrstuvwxyz', D = '23456789', ALL = U + L + D;
  for (;;) {
    const pw = Array.from({ length: Math.max(length, PASSWORD_MIN) }, () => ALL[randomInt(ALL.length)]!).join('');
    if ([...pw].some((c) => U.includes(c)) && [...pw].some((c) => L.includes(c)) && [...pw].some((c) => D.includes(c))) return pw;
  }
}
