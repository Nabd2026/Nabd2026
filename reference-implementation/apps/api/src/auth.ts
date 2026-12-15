import { createHash, randomBytes } from 'node:crypto';
import { ForbiddenError, can, hashPassword, verifyPassword, type Permission, type Role } from '@nabd/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { withTenant, type Pool } from '@nabd/db';

export const SESSION_COOKIE = 'nabd_session';
export const SESSION_HOURS = 12;
export type Auth = { tenantId: string; userId: string; role: Role; sessionId: string };
type Authed = FastifyRequest & { auth?: Auth };

export const authOf = (req: FastifyRequest): Auth => {
  const a = (req as Authed).auth;
  if (!a) throw new ForbiddenError('ANONYMOUS', 'authentication');
  return a;
};

const sha256 = (s: string): Buffer => createHash('sha256').update(s).digest();

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}
export const sessionCookie = (token: string, secure: boolean, maxAgeSec = SESSION_HOURS * 3600): string =>
  `${SESSION_COOKIE}=${token}; HttpOnly; ${secure ? 'Secure; ' : ''}SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`;

export function createAuth(pool: Pool) {
  let dummy: Promise<string> | null = null;
  const dummyHash = (): Promise<string> => (dummy ??= hashPassword('dummy-password-for-constant-time-work'));

  return {
    /** Same amount of hashing work for unknown users; generic failure; lockout handled in SQL (auth_record_login). */
    async login(email: string, password: string, meta: { ip: string; ua: string }): Promise<{ ok: true; token: string; tenantId: string; role: Role } | { ok: false }> {
      const u = (await pool.query('SELECT * FROM auth_lookup_user($1)', [email])).rows[0];
      const v = await verifyPassword(password, u?.password_hash ?? (await dummyHash()));
      const locked = u?.locked_until && new Date(u.locked_until) > new Date();
      if (!u || !u.is_active || locked || !v.ok) {
        if (u && !locked) await pool.query('SELECT auth_record_login($1, false)', [u.id]);
        return { ok: false };
      }
      await pool.query('SELECT auth_record_login($1, true)', [u.id]);
      const token = randomBytes(32).toString('base64url');
      await withTenant(pool, u.tenant_id, async (c) => {
        await c.query(`INSERT INTO sessions (tenant_id, user_id, token_hash, ip, user_agent, expires_at) VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6))`,
          [u.tenant_id, u.id, sha256(token), meta.ip, meta.ua.slice(0, 200), SESSION_HOURS]);
        if (v.needsRehash) await c.query('UPDATE users SET password_hash = $2 WHERE id = $1', [u.id, await hashPassword(password)]); // transparent parameter upgrade
      });
      return { ok: true, token, tenantId: u.tenant_id, role: u.role };
    },

    async authenticate(req: FastifyRequest, reply: FastifyReply) {
      const token = readCookie(req.headers.cookie, SESSION_COOKIE);
      const s = token ? (await pool.query('SELECT * FROM auth_lookup_session($1)', [sha256(token)])).rows[0] : undefined;
      if (!s || s.revoked_at || !s.is_active || new Date(s.expires_at) <= new Date()) return reply.code(401).send({ error: 'UNAUTHENTICATED' });
      (req as Authed).auth = { tenantId: s.tenant_id, userId: s.user_id, role: s.role, sessionId: s.session_id };
    },

    async logout(a: Auth): Promise<void> {
      await withTenant(pool, a.tenantId, (c) => c.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [a.sessionId]));
    },
  };
}

/** Deny by default: every route declares the permission it needs. */
export const need = (perm: Permission) => async (req: FastifyRequest, reply: FastifyReply) => {
  if (!can(authOf(req).role, perm)) return reply.code(403).send({ error: 'FORBIDDEN' });
};

/** CSRF defense in depth next to SameSite=Strict: state-changing calls need a custom header that cross-site pages cannot send (no CORS is enabled). */
export const csrfGuard = async (req: FastifyRequest, reply: FastifyReply) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-requested-with'] !== 'nabd') return reply.code(403).send({ error: 'CSRF' });
};
