import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  can, cardsCsv, checkUserChange, decryptSecret, generatePassword, hashPassword, maskIdentity, messagesCsv, redactPII, syncTemplates, verifyPassword,
  type Envelope, type GraphClient, type Keyring, type Permission,
} from '@nabd/core';
import { PgTemplateRepo, withTenant, type Pool, type PoolClient } from '@nabd/db';
import { authOf, csrfGuard, need } from './auth.ts';
import { audit } from './routes-dashboard.ts';

type Pre = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export type AdminDeps = { pool: Pool; keyring: Keyring; graph: GraphClient; metaConfigured: boolean };
const ROLE = z.enum(['ADMIN', 'OPERATOR', 'VIEWER']);
const IDENT = `
  LEFT JOIN LATERAL (SELECT value FROM contact_identities WHERE contact_id = ct.id AND kind = 'PHONE' ORDER BY first_seen_at DESC LIMIT 1) ph ON true
  LEFT JOIN LATERAL (SELECT value FROM contact_identities WHERE contact_id = ct.id AND kind = 'BSUID' AND is_current LIMIT 1) bs ON true`;

/** Templates registry, CSV exports, user administration and password change. */
export function registerAdminRoutes(app: FastifyInstance, deps: AdminDeps, authenticate: Pre): void {
  const { pool, keyring, graph } = deps;
  const read = (perm: Permission) => [authenticate, need(perm)];
  const write = (perm: Permission) => [authenticate, csrfGuard, need(perm)];

  /* ───────── Meta templates (only APPROVED is sendable) ───────── */
  app.post('/api/v1/whatsapp/connections/:id/templates/sync', { preHandler: write('connections:manage'), config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!deps.metaConfigured) return reply.code(503).send({ error: 'META_NOT_CONFIGURED' });
    const a = authOf(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const row = (await withTenant(pool, a.tenantId, (c) => c.query('SELECT account_type, waba_id, status, access_token_enc FROM whatsapp_connections WHERE id = $1', [id]))).rows[0];
    if (!row || !['WHATSAPP_BUSINESS_APP_COEXISTENCE', 'WHATSAPP_BUSINESS_PLATFORM'].includes(row.account_type) || !row.waba_id || !row.access_token_enc || !['ACTIVE', 'VERIFYING', 'DEGRADED'].includes(row.status)) return reply.code(409).send({ error: 'CONNECTION_NOT_READY' });
    let token: string;
    try { token = decryptSecret(row.access_token_enc as Envelope, keyring, `tenant:${a.tenantId}:connection:${id}:access_token`); } catch { return reply.code(409).send({ error: 'TOKEN_UNREADABLE' }); }
    try {
      const r = await syncTemplates({ graph, repo: new PgTemplateRepo(pool, a.tenantId) }, { connectionId: id, wabaId: row.waba_id, token });
      await withTenant(pool, a.tenantId, (c) => audit(c, a.tenantId, a.userId, 'TEMPLATES_SYNCED', 'connection', id, r));
      return r;
    } catch { return reply.code(502).send({ error: 'META_ERROR' }); }
  });

  app.get('/api/v1/templates', { preHandler: read('conversations:read') }, async (req) => {
    const { connectionId } = z.object({ connectionId: z.uuid() }).parse(req.query);
    return new PgTemplateRepo(pool, authOf(req).tenantId).list(connectionId);
  });

  /* ───────── CSV exports (ADMIN: messages:export). Masked/redacted unless ?pii=1 AND pii:read. Every export is audited (counts only). ───────── */
  const exportQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(30), pii: z.enum(['0', '1']).default('0') });
  const CAP = 50_000;
  const send = (reply: FastifyReply, name: string, csv: string, truncated: boolean) => {
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`).header('cache-control', 'no-store');
    if (truncated) reply.header('x-truncated', '1');
    return reply.send(csv);
  };
  const contactOf = (r: Record<string, any>, pii: boolean): string => (pii ? (r['display_name'] ?? r['phone'] ?? r['bsuid'] ?? '—') : maskIdentity({ phone: r['phone'] ?? null, bsuid: r['bsuid'] ?? null, parentBsuid: null, username: null, displayName: null }));
  const textOf = (s: string | null, pii: boolean): string | null => (s === null ? null : pii ? s : redactPII(s).text);

  app.get('/api/v1/export/cards.csv', { preHandler: read('messages:export') }, async (req, reply) => {
    const a = authOf(req);
    const q = exportQuery.parse(req.query);
    const pii = q.pii === '1' && can(a.role, 'pii:read');
    const rows = await withTenant(pool, a.tenantId, async (c) => {
      const r = (await c.query(
        `SELECT lc.created_at, lc.priority, lc.status, lc.intent, lc.handled_at, m.text_content, ct.display_name, ph.value AS phone, bs.value AS bsuid
         FROM live_cards lc JOIN messages m ON m.id = lc.message_id JOIN conversations cv ON cv.id = lc.conversation_id JOIN contacts ct ON ct.id = cv.contact_id ${IDENT}
         WHERE lc.created_at >= now() - make_interval(days => $1) ORDER BY lc.created_at DESC LIMIT ${CAP + 1}`, [q.days])).rows;
      await audit(c, a.tenantId, a.userId, 'EXPORT_CARDS', 'export', null, { rows: Math.min(r.length, CAP), days: q.days, pii });
      return r;
    });
    return send(reply, 'nabd-cards', cardsCsv(rows.slice(0, CAP).map((r) => ({ createdAt: r.created_at, priority: r.priority, status: r.status, intent: r.intent, contact: contactOf(r, pii), text: textOf(r.text_content, pii), handledAt: r.handled_at }))), rows.length > CAP);
  });

  app.get('/api/v1/export/messages.csv', { preHandler: read('messages:export') }, async (req, reply) => {
    const a = authOf(req);
    const q = exportQuery.parse(req.query);
    const pii = q.pii === '1' && can(a.role, 'pii:read');
    const rows = await withTenant(pool, a.tenantId, async (c) => {
      const r = (await c.query(
        `SELECT COALESCE(m.provider_timestamp, m.received_at) AS at, m.direction, m.origin, m.message_type, m.text_content, m.delivery_status, m.is_historical, ct.display_name, ph.value AS phone, bs.value AS bsuid
         FROM messages m JOIN contacts ct ON ct.id = m.contact_id ${IDENT}
         WHERE m.received_at >= now() - make_interval(days => $1) ORDER BY m.received_at DESC LIMIT ${CAP + 1}`, [q.days])).rows;
      await audit(c, a.tenantId, a.userId, 'EXPORT_MESSAGES', 'export', null, { rows: Math.min(r.length, CAP), days: q.days, pii });
      return r;
    });
    return send(reply, 'nabd-messages', messagesCsv(rows.slice(0, CAP).map((r) => ({ at: r.at, direction: r.direction, origin: r.origin, type: r.message_type, contact: contactOf(r, pii), text: textOf(r.text_content, pii), delivery: r.delivery_status, historical: r.is_historical }))), rows.length > CAP);
  });

  /* ───────── Users (ADMIN: users:manage). Temporary passwords are shown ONCE; every change revokes the target's sessions. Users should replace temporary passwords promptly (enforcement is not implemented yet). ───────── */
  const revoke = (c: PoolClient, userId: string) => c.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  const admins = async (c: PoolClient): Promise<number> => Number((await c.query(`SELECT count(*)::int AS n FROM users WHERE role = 'ADMIN' AND is_active`)).rows[0].n);

  app.get('/api/v1/users', { preHandler: read('users:manage') }, async (req) =>
    withTenant(pool, authOf(req).tenantId, async (c) => (await c.query('SELECT id, email, role, is_active AS "isActive", last_login_at AS "lastLoginAt", created_at AS "createdAt" FROM users ORDER BY created_at')).rows));

  app.post('/api/v1/users', { preHandler: write('users:manage'), config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = authOf(req);
    const b = z.object({ email: z.string().email().max(254), role: ROLE }).parse(req.body);
    const temporaryPassword = generatePassword();
    const hash = await hashPassword(temporaryPassword);
    try {
      const id = await withTenant(pool, a.tenantId, async (c) => {
        const row = (await c.query('INSERT INTO users (tenant_id, email, password_hash, role) VALUES ($1, lower($2), $3, $4) RETURNING id', [a.tenantId, b.email, hash, b.role])).rows[0];
        await audit(c, a.tenantId, a.userId, 'USER_CREATED', 'user', row.id, { role: b.role });
        return row.id as string;
      });
      return { id, email: b.email.toLowerCase(), role: b.role, temporaryPassword }; // shown once; the user must change it
    } catch (e) {
      if ((e as { code?: string }).code === '23505') return reply.code(409).send({ error: 'EMAIL_EXISTS' });
      throw e;
    }
  });

  const guarded = async (req: FastifyRequest, reply: FastifyReply, action: 'DEACTIVATE' | 'CHANGE_ROLE' | 'RESET_PASSWORD', newRole?: 'ADMIN' | 'OPERATOR' | 'VIEWER') => {
    const a = authOf(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return withTenant(pool, a.tenantId, async (c) => {
      const t = (await c.query('SELECT role, is_active FROM users WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!t) return reply.code(404).send({ error: 'NOT_FOUND' });
      const verdict = checkUserChange({ actorId: a.userId, targetId: id, targetRole: t.role, targetActive: t.is_active, action, ...(newRole ? { newRole } : {}), activeAdmins: await admins(c) });
      if (!verdict.ok) return reply.code(409).send({ error: verdict.reason });
      let temporaryPassword: string | undefined;
      if (action === 'DEACTIVATE') await c.query('UPDATE users SET is_active = false WHERE id = $1', [id]);
      else if (action === 'CHANGE_ROLE') await c.query('UPDATE users SET role = $2 WHERE id = $1', [id, newRole]);
      else { temporaryPassword = generatePassword(); await c.query('UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1', [id, await hashPassword(temporaryPassword)]); }
      await revoke(c, id);
      await audit(c, a.tenantId, a.userId, `USER_${action}`, 'user', id, newRole ? { role: newRole } : {});
      return { ok: true, ...(temporaryPassword ? { temporaryPassword } : {}) };
    });
  };
  app.post('/api/v1/users/:id/deactivate', { preHandler: write('users:manage') }, (req, reply) => guarded(req, reply, 'DEACTIVATE'));
  app.post('/api/v1/users/:id/reset-password', { preHandler: write('users:manage') }, (req, reply) => guarded(req, reply, 'RESET_PASSWORD'));
  app.post('/api/v1/users/:id/role', { preHandler: write('users:manage') }, (req, reply) => guarded(req, reply, 'CHANGE_ROLE', z.object({ role: ROLE }).parse(req.body).role));

  /** Any signed-in user changes THEIR password (temporary passwords must be replaced). Other sessions are revoked. */
  app.post('/api/v1/auth/change-password', { preHandler: [authenticate, csrfGuard], config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = authOf(req);
    const b = z.object({ current: z.string().min(1).max(256), next: z.string().min(12).max(256) }).parse(req.body);
    if (b.current === b.next) return reply.code(422).send({ error: 'SAME_PASSWORD' });
    return withTenant(pool, a.tenantId, async (c) => {
      const row = (await c.query('SELECT password_hash FROM users WHERE id = $1', [a.userId])).rows[0];
      if (!row || !(await verifyPassword(b.current, row.password_hash)).ok) return reply.code(403).send({ error: 'WRONG_PASSWORD' });
      await c.query('UPDATE users SET password_hash = $2 WHERE id = $1', [a.userId, await hashPassword(b.next)]);
      await c.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL', [a.userId, a.sessionId]);
      await audit(c, a.tenantId, a.userId, 'PASSWORD_CHANGED', 'user', a.userId);
      return { ok: true };
    });
  });
}
