import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import QRCode from 'qrcode';
import {
  ForbiddenError, WEBHOOK_MAX_BYTES, applyTransition, can, completeEmbeddedSignup, ingestWebhook, initialStatusFor, maskIdentity, redactPII,
  verifyWebhookChallenge, type GraphClient, type Keyring, type ProviderRouter,
} from '@nabd/core';
import { authOf, createAuth, csrfGuard, need, sessionCookie } from './auth.ts';
import { LinkedDeviceManager } from './linked-devices.ts';
import { registerAdminRoutes } from './routes-admin.ts';
import { registerDashboardRoutes } from './routes-dashboard.ts';
import type { Env } from './env.ts';
import { PgConnectionRepo, PgIngestStore, withTenant, type Pool } from '@nabd/db';

export type ApiDeps = { env: Env; pool: Pool; redis?: { ping(): Promise<string> } | undefined; graph: GraphClient; keyring: Keyring; linkedDevices: LinkedDeviceManager; ai?: ProviderRouter | null };

const UNSUPPORTED_MESSENGER_AR =
  'هذا النوع غير مدعوم في مسار Meta القديم. استخدم ربط الأجهزة المرتبطة عبر QR مع العلم أنه مسار غير رسمي.';

export async function buildServer(deps: ApiDeps): Promise<FastifyInstance> {
  const { env, pool } = deps;
  const secure = env.NODE_ENV === 'production';
  const metaConfigured = Boolean(env.META_APP_ID && env.META_APP_SECRET && env.META_WEBHOOK_VERIFY_TOKEN && env.META_EMBEDDED_SIGNUP_CONFIG_ID);
  const app = Fastify({
    trustProxy: true, bodyLimit: 1_048_576, genReqId: () => randomUUID(),
    logger: { level: secure ? 'info' : 'debug', redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-hub-signature-256"]'] },
  });
  await app.register(helmet);
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  await app.register(fastifyStatic, { root: webRoot, wildcard: false });
  const auth = createAuth(pool);
  const authed = [auth.authenticate, csrfGuard];
  app.addHook('onClose', async () => { await deps.linkedDevices.closeAll(); });

  app.setErrorHandler((err: { statusCode?: number } & Error, req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'VALIDATION', fields: err.issues.map((i) => i.path.join('.')) });
    if (err instanceof ForbiddenError) return reply.code(403).send({ error: 'FORBIDDEN' });
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ err }, 'unhandled error'); // never echo internals to the client
    return reply.code(status).send({ error: status === 500 ? 'INTERNAL' : err.message });
  });

  /* ───────── health ───────── */
  app.get('/health', { config: { rateLimit: false } }, async () => ({ ok: true }));
  app.get('/ready', { config: { rateLimit: false } }, async (_req, reply) => {
    try { await pool.query('SELECT 1'); if (deps.redis) await deps.redis.ping(); return { ok: true }; } catch { return reply.code(503).send({ ok: false }); }
  });

  /* ───────── Meta webhook: raw bytes in, signature first, durable write, then exactly 200 ───────── */
  await app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: WEBHOOK_MAX_BYTES + 1024 }, (_req, body, done) => done(null, body));
    const store = new PgIngestStore(pool);
    const secrets = env.META_APP_SECRET ? [env.META_APP_SECRET, ...(env.META_APP_SECRET_PREVIOUS ? [env.META_APP_SECRET_PREVIOUS] : [])] : [];
    scope.get('/webhooks/whatsapp', { config: { rateLimit: false } }, async (req, reply) => {
      if (!env.META_WEBHOOK_VERIFY_TOKEN) return reply.code(503).send('Meta webhook is not configured');
      const r = verifyWebhookChallenge(req.query as Record<string, string | string[] | undefined>, env.META_WEBHOOK_VERIFY_TOKEN);
      return r.ok ? reply.type('text/plain').send(r.challenge) : reply.code(403).send('forbidden');
    });
    scope.post('/webhooks/whatsapp', { config: { rateLimit: false } }, async (req, reply) => {
      if (!secrets.length) return reply.code(503).send('Meta webhook is not configured');
      const out = await ingestWebhook(store, {
        rawBody: req.body as Buffer, signature256: req.headers['x-hub-signature-256'] as string | undefined, appSecrets: secrets,
        correlationId: req.id, now: new Date(), onRejected: (reason) => req.log.warn({ reason }, 'webhook rejected'),
      });
      return reply.code(out.status).type('text/plain').send(out.body);
    });
  });

  /* ───────── auth ───────── */
  app.post('/api/v1/auth/login', { preHandler: [csrfGuard], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(256) }).parse(req.body);
    const r = await auth.login(body.email, body.password, { ip: req.ip, ua: String(req.headers['user-agent'] ?? '') });
    if (!r.ok) return reply.code(401).send({ error: 'INVALID_CREDENTIALS' });
    return reply.header('set-cookie', sessionCookie(r.token, secure)).send({ ok: true, role: r.role });
  });
  app.post('/api/v1/auth/logout', { preHandler: authed }, async (req, reply) => {
    await auth.logout(authOf(req));
    return reply.header('set-cookie', sessionCookie('', secure, 0)).send({ ok: true });
  });
  app.get('/api/v1/auth/me', { preHandler: [auth.authenticate] }, async (req) => ({ ...authOf(req), sessionId: undefined }));

  /* ───────── WhatsApp connections: direct linked-device QR + legacy Meta records ───────── */
  app.get('/api/v1/whatsapp/connections', { preHandler: [auth.authenticate, need('connections:read')] }, async (req) => {
    const a = authOf(req);
    // The API role is tenant-scoped; restoring here is deliberately bounded to the
    // authenticated tenant rather than using a cross-tenant system query.
    await deps.linkedDevices.restoreTenant(a.tenantId).catch(() => undefined);
    const rows = await withTenant(pool, a.tenantId, async (c) => (await c.query(
      `SELECT id, account_type, status, display_name, display_phone_number, quality_rating, webhook_subscribed, first_event_at, last_event_at,
              history_sync_state, history_sync_progress, last_error_code, created_at
       FROM whatsapp_connections ORDER BY created_at DESC`)).rows);
    return rows;
  });

  app.post('/api/v1/whatsapp/connections', { preHandler: [...authed, need('connections:manage')], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = authOf(req);
    const body = z.object({
      accountType: z.enum(['WHATSAPP_BUSINESS_APP_COEXISTENCE', 'WHATSAPP_BUSINESS_PLATFORM', 'WHATSAPP_MESSENGER_PERSONAL', 'WHATSAPP_LINKED_DEVICE']).default('WHATSAPP_LINKED_DEVICE'),
      displayName: z.string().trim().max(80).optional(),
    }).parse(req.body ?? {});
    if (body.accountType === 'WHATSAPP_LINKED_DEVICE') {
      const conn = await withTenant(pool, a.tenantId, async (c) => (await c.query(
        `INSERT INTO whatsapp_connections (tenant_id, account_type, status, strict_qr, display_name)
         SELECT $1, $2, 'LINKED_DEVICE_CONNECTING', true, $3 FROM tenants t WHERE t.id = $1 RETURNING id`,
        [a.tenantId, body.accountType, body.displayName ?? null])).rows[0]);
      if (!conn) return reply.code(404).send({ error: 'TENANT_NOT_FOUND' });
      try {
        await deps.linkedDevices.start(a.tenantId, conn.id, null);
        return reply.send({ connectionId: conn.id, status: 'LINKED_DEVICE_CONNECTING', mode: 'DIRECT_LINKED_DEVICE_QR' });
      } catch {
        await withTenant(pool, a.tenantId, (c) => c.query(
          `UPDATE whatsapp_connections SET status = 'FAILED', last_error_code = 'QR_SESSION_INIT_FAILED', updated_at = now() WHERE id = $1`, [conn.id]));
        return reply.code(503).send({ error: 'QR_SESSION_INIT_FAILED', messageAr: 'تعذّر بدء جلسة QR. أعد المحاولة أو راجع سجلات الخادم دون تسجيل رمز QR.' });
      }
    }
    if (['WHATSAPP_BUSINESS_APP_COEXISTENCE', 'WHATSAPP_BUSINESS_PLATFORM'].includes(body.accountType) && !metaConfigured) {
      return reply.code(503).send({ error: 'META_NOT_CONFIGURED', messageAr: 'إعدادات Meta غير مكتملة؛ يمكن استخدام ربط QR المباشر دونها، أما مسارات WhatsApp Business القديمة فتحتاج إعدادها.' });
    }
    return withTenant(pool, a.tenantId, async (c) => {
      const initial = initialStatusFor(body.accountType);
      const conn = (await c.query(
        `INSERT INTO whatsapp_connections (tenant_id, account_type, status, strict_qr, display_name)
         SELECT $1, $2, $3, t.strict_qr, $4 FROM tenants t WHERE t.id = $1 RETURNING id`, [a.tenantId, body.accountType, initial, body.displayName ?? null])).rows[0];
      if (initial !== 'DRAFT') return reply.send({ connectionId: conn.id, status: initial, messageAr: UNSUPPORTED_MESSENGER_AR }); // modelled, never connectable
      await c.query('UPDATE whatsapp_connections SET status = $2, updated_at = now() WHERE id = $1', [conn.id, applyTransition('DRAFT', 'EMBEDDED_SIGNUP_STARTED')]);
      const attempt = (await c.query(
        `INSERT INTO connection_attempts (tenant_id, user_id, connection_id, es_version, expires_at) VALUES ($1, $2, $3, $4, now() + interval '15 minutes') RETURNING id, expires_at`,
        [a.tenantId, a.userId, conn.id, env.META_ES_VERSION])).rows[0];
      return reply.send({
        connectionId: conn.id, attemptId: attempt.id, expiresAt: attempt.expires_at,
        // v5: coexistence onboarding is ON by default; QR-only product → never opt out of `whatsapp_business_app_onboarding`.
        launch: { appId: env.META_APP_ID, configId: env.META_EMBEDDED_SIGNUP_CONFIG_ID, graphVersion: env.META_GRAPH_API_VERSION, extras: { setup: {}, version: env.META_ES_VERSION } },
      });
    });
  });

  app.get('/api/v1/whatsapp/connections/:id/qr', { preHandler: [auth.authenticate, need('connections:manage')], config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = authOf(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const row = await withTenant(pool, a.tenantId, async (c) => (await c.query(
      'SELECT account_type, status FROM whatsapp_connections WHERE id = $1', [id])).rows[0]);
    if (!row) return reply.code(404).send({ error: 'CONNECTION_NOT_FOUND' });
    if (row.account_type !== 'WHATSAPP_LINKED_DEVICE') return reply.code(409).send({ error: 'NOT_A_LINKED_DEVICE' });
    if (['DISCONNECTED', 'CANCELLED', 'FAILED', 'REAUTH_REQUIRED'].includes(row.status)) {
      return reply.header('cache-control', 'private, no-store').send({ status: row.status, qrImage: null });
    }
    const state = await deps.linkedDevices.qr(a.tenantId, id);
    const qrImage = state.qr ? await QRCode.toDataURL(state.qr, { width: 280, margin: 2, errorCorrectionLevel: 'M' }) : null;
    return reply.header('cache-control', 'private, no-store').header('pragma', 'no-cache').send({ status: state.status, qrImage });
  });

  app.post('/api/v1/whatsapp/connections/:id/qr/refresh', { preHandler: [...authed, need('connections:manage')], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = authOf(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const row = await withTenant(pool, a.tenantId, async (c) => (await c.query(
      `SELECT account_type, status FROM whatsapp_connections WHERE id = $1`, [id])).rows[0]);
    if (!row) return reply.code(404).send({ error: 'CONNECTION_NOT_FOUND' });
    if (row.account_type !== 'WHATSAPP_LINKED_DEVICE') return reply.code(409).send({ error: 'NOT_A_LINKED_DEVICE' });
    if (['LINKED_DEVICE_CONNECTED'].includes(row.status)) return reply.code(409).send({ error: 'ALREADY_CONNECTED' });
    const state = await deps.linkedDevices.refreshQr(a.tenantId, id);
    return reply.send({ status: state.status, refreshed: true });
  });

  app.delete('/api/v1/whatsapp/connections/:id', { preHandler: [...authed, need('connections:manage')], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = authOf(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const row = await withTenant(pool, a.tenantId, async (c) => (await c.query(
      'SELECT account_type FROM whatsapp_connections WHERE id = $1', [id])).rows[0]);
    if (!row) return reply.code(404).send({ error: 'CONNECTION_NOT_FOUND' });
    if (row.account_type !== 'WHATSAPP_LINKED_DEVICE') return reply.code(409).send({ error: 'UNSUPPORTED_DISCONNECT_FLOW' });
    await deps.linkedDevices.disconnect(a.tenantId, id);
    return reply.send({ ok: true, status: 'DISCONNECTED' });
  });

  app.post('/api/v1/whatsapp/embedded-signup/complete', { preHandler: [...authed, need('connections:manage')], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!metaConfigured) return reply.code(503).send({ error: 'META_NOT_CONFIGURED' });
    const a = authOf(req);
    const body = z.object({ attemptId: z.uuid(), code: z.string().min(1).max(2048).nullable(), signupEvent: z.unknown() }).parse(req.body);
    const result = await completeEmbeddedSignup(
      { repo: new PgConnectionRepo(pool, a.tenantId), graph: deps.graph, keyring: deps.keyring, clock: () => new Date() },
      { attemptId: body.attemptId, tenantId: a.tenantId, userId: a.userId, code: body.code, signupEvent: body.signupEvent },
    );
    return reply.code(result.ok ? 200 : 422).send(result); // the result never contains tokens
  });

  /* ───────── live cards (+ SSE) ───────── */
  const CARD_SQL = `
    SELECT lc.id, lc.seq, lc.priority, lc.intent, lc.status, lc.created_at, m.text_content, ct.display_name, ct.username, ph.value AS phone, bs.value AS bsuid
    FROM live_cards lc JOIN messages m ON m.id = lc.message_id JOIN conversations cv ON cv.id = lc.conversation_id JOIN contacts ct ON ct.id = cv.contact_id
    LEFT JOIN LATERAL (SELECT value FROM contact_identities WHERE contact_id = ct.id AND kind = 'PHONE' ORDER BY first_seen_at DESC LIMIT 1) ph ON true
    LEFT JOIN LATERAL (SELECT value FROM contact_identities WHERE contact_id = ct.id AND kind = 'BSUID' AND is_current LIMIT 1) bs ON true`;
  const shape = (r: Record<string, any>, pii: boolean) => ({
    id: r['id'], seq: Number(r['seq']), priority: r['priority'], intent: r['intent'], status: r['status'], createdAt: r['created_at'],
    contact: { masked: maskIdentity({ phone: r['phone'], bsuid: r['bsuid'], parentBsuid: null, username: null, displayName: null }), ...(pii ? { name: r['display_name'], phone: r['phone'], username: r['username'] } : {}) },
    text: pii ? r['text_content'] : redactPII(r['text_content'] ?? '').text, // roles without pii:read never see raw identifiers or personal data in text
  });

  app.get('/api/v1/live-cards', { preHandler: [auth.authenticate, need('conversations:read')] }, async (req) => {
    const a = authOf(req);
    return withTenant(pool, a.tenantId, async (c) => (await c.query(`${CARD_SQL} ORDER BY lc.seq DESC LIMIT 100`)).rows.map((r) => shape(r, can(a.role, 'pii:read'))));
  });

  app.post('/api/v1/live-cards/:id/handle', { preHandler: [...authed, need('conversations:write')] }, async (req) => {
    const a = authOf(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    await withTenant(pool, a.tenantId, (c) => c.query(`UPDATE live_cards SET status = 'HANDLED', handled_by = $2, handled_at = now() WHERE id = $1`, [id, a.userId]));
    return { ok: true };
  });

  app.get('/api/v1/stream', { preHandler: [auth.authenticate, need('conversations:read')], config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = authOf(req);
    const pii = can(a.role, 'pii:read');
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    let last = Number(req.headers['last-event-id'] ?? 0) || 0; // browsers resend the last seen id on reconnect
    let closed = false;
    req.raw.on('close', () => { closed = true; });
    res.write(': connected\n\n');
    while (!closed) {
      const rows = await withTenant(pool, a.tenantId, async (c) => (await c.query(`${CARD_SQL} WHERE lc.seq > $1 ORDER BY lc.seq LIMIT 50`, [last])).rows).catch(() => []);
      for (const r of rows) { const card = shape(r, pii); last = Math.max(last, card.seq); res.write(`id: ${card.seq}\nevent: card\ndata: ${JSON.stringify(card)}\n\n`); }
      res.write(': ping\n\n');
      await new Promise((r) => setTimeout(r, 3000));
    }
    res.end();
  });

  registerDashboardRoutes(app, { pool, keyring: deps.keyring, ai: deps.ai ?? null }, auth.authenticate);
  registerAdminRoutes(app, { pool, keyring: deps.keyring, graph: deps.graph, metaConfigured }, auth.authenticate);
  app.get('/*', async (_req, reply) => reply.sendFile('index.html'));
  return app;
}
