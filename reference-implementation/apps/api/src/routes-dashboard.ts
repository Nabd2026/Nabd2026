import { randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  SsrfError, approveOutbound, assertSafeOutboundUrl, can, draftRadarRule, draftToKeywordRule, dryRun, encryptSecret, maskIdentity, normalizeText, radarActivationGate,
  redactPII, requestOutbound, ruleVersionHash, templateLookupFrom, runDraftTests, standardAlertRule, summarize, validateKeywordRule, validateRuleDefinition, validateRuleDraft,
  RadarDraftError, type Keyring, type Permission, type ProviderRouter,
} from '@nabd/core';
import { PgOutboundRepo, PgTemplateRepo, withTenant, type Pool, type PoolClient } from '@nabd/db';
import { authOf, csrfGuard, need } from './auth.ts';

type Pre = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export type DashboardDeps = { pool: Pool; keyring: Keyring; ai: ProviderRouter | null };

const resolveAll = async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((a) => a.address);
const isTz = (tz: string): boolean => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };
export const audit = (c: PoolClient, tenantId: string, userId: string, action: string, entity: string, entityId: string | null, metadata: Record<string, unknown> = {}) =>
  c.query('INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity, entity_id, metadata) VALUES ($1,$2,$3,$4,$5,$6)', [tenantId, userId, action, entity, entityId, JSON.stringify(metadata)]);
export const person = (r: Record<string, any>, pii: boolean) => ({
  masked: maskIdentity({ phone: r['phone'] ?? null, bsuid: r['bsuid'] ?? null, parentBsuid: null, username: null, displayName: null }),
  ...(pii ? { name: r['display_name'] ?? null, phone: r['phone'] ?? null, username: r['username'] ?? null } : {}),
});
export const text = (s: string | null, pii: boolean): string | null => (s === null ? null : pii ? s : redactPII(s).text); // roles without pii:read never see raw personal data

const CardCase = z.object({ text: z.string().max(500), shouldMatch: z.boolean() });

/** Every dashboard page's data. Deny by default: each route names its permission; writes also require the CSRF header. */
export function registerDashboardRoutes(app: FastifyInstance, deps: DashboardDeps, authenticate: Pre): void {
  const { pool, keyring, ai } = deps;
  const read = (perm: Permission) => [authenticate, need(perm)];
  const write = (perm: Permission) => [authenticate, csrfGuard, need(perm)];

  /* ───────── Overview / Analytics ───────── */
  app.get('/api/v1/overview', { preHandler: read('conversations:read') }, async (req) => {
    const a = authOf(req);
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(30).default(7) }).parse(req.query);
    const to = new Date();
    const from = new Date(to.getTime() - days * 86_400_000);
    const CAP = 200_000; // beyond this move to SQL aggregation / materialized views (docs/OPERATIONS.md)
    return withTenant(pool, a.tenantId, async (c) => {
      const tz: string = (await c.query('SELECT timezone FROM tenants WHERE id = $1', [a.tenantId])).rows[0]?.timezone ?? 'UTC';
      const msgs = (await c.query(`SELECT direction, origin, COALESCE(provider_timestamp, received_at) AS at, is_historical FROM messages WHERE received_at >= $1 AND received_at < $2 ORDER BY received_at DESC LIMIT ${CAP + 1}`, [from, to])).rows;
      const cards = (await c.query('SELECT priority, status, intent, created_at, handled_at FROM live_cards WHERE created_at >= $1 AND created_at < $2', [from, to])).rows;
      const conns = (await c.query('SELECT status, count(*)::int AS n FROM whatsapp_connections GROUP BY status')).rows;
      const summary = summarize({
        messages: msgs.slice(0, CAP).map((r) => ({ direction: r.direction, origin: r.origin, at: r.at, isHistorical: r.is_historical })),
        cards: cards.map((r) => ({ priority: r.priority, status: r.status, intent: r.intent, createdAt: r.created_at, handledAt: r.handled_at })), from, to, timeZone: tz,
      });
      return { summary, timeZone: tz, truncated: msgs.length > CAP, connections: Object.fromEntries(conns.map((r) => [r.status, r.n])) };
    });
  });

  /* ───────── Conversations ───────── */
  app.get('/api/v1/conversations', { preHandler: read('conversations:read') }, async (req) => {
    const a = authOf(req);
    const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), q: z.string().trim().max(100).optional(), status: z.enum(['OPEN', 'PENDING', 'RESOLVED', 'ARCHIVED']).optional() }).parse(req.query);
    const pii = can(a.role, 'pii:read');
    const needle = q.q ? `%${normalizeText(q.q).replace(/[\\%_]/g, '\\$&')}%` : null; // trigram-indexed ILIKE on the normalized text
    const rows = await withTenant(pool, a.tenantId, async (c) => (await c.query(
      `SELECT cv.id, cv.connection_id, cv.status, cv.last_message_at, cv.last_customer_inbound_at, cv.unread_count, ct.display_name, ct.username, ph.value AS phone, bs.value AS bsuid,
         (SELECT m.text_content FROM messages m WHERE m.conversation_id = cv.id ORDER BY COALESCE(m.provider_timestamp, m.received_at) DESC LIMIT 1) AS last_text
       FROM conversations cv JOIN contacts ct ON ct.id = cv.contact_id
       LEFT JOIN LATERAL (SELECT value FROM contact_identities WHERE contact_id = ct.id AND kind = 'PHONE' ORDER BY first_seen_at DESC LIMIT 1) ph ON true
       LEFT JOIN LATERAL (SELECT value FROM contact_identities WHERE contact_id = ct.id AND kind = 'BSUID' AND is_current LIMIT 1) bs ON true
       WHERE ($2::text IS NULL OR cv.status = $2)
         AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM messages m2 WHERE m2.conversation_id = cv.id AND m2.text_normalized ILIKE $3 ESCAPE '\\'))
       ORDER BY cv.last_message_at DESC NULLS LAST LIMIT $1`, [q.limit, q.status ?? null, needle])).rows);
    return rows.map((r) => {
      const inbound = r.last_customer_inbound_at ? new Date(r.last_customer_inbound_at).getTime() : null;
      return {
        id: r.id, connectionId: r.connection_id, status: r.status, unread: r.unread_count, lastMessageAt: r.last_message_at, contact: person(r, pii), lastText: text(r.last_text, pii),
        serviceWindow: { open: inbound !== null && Date.now() - inbound < 86_400_000, closesAt: inbound ? new Date(inbound + 86_400_000).toISOString() : null }, // 24h anchor = customer messages only
      };
    });
  });

  app.get('/api/v1/conversations/:id/messages', { preHandler: read('conversations:read') }, async (req) => {
    const a = authOf(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const q = z.object({ before: z.coerce.date().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).parse(req.query);
    const pii = can(a.role, 'pii:read');
    const rows = await withTenant(pool, a.tenantId, async (c) => (await c.query(
      `SELECT id, direction, origin, message_type, text_content, COALESCE(provider_timestamp, received_at) AS at, is_historical, delivery_status
       FROM messages WHERE conversation_id = $1 AND ($2::timestamptz IS NULL OR COALESCE(provider_timestamp, received_at) < $2)
       ORDER BY COALESCE(provider_timestamp, received_at) DESC LIMIT $3`, [id, q.before ?? null, q.limit])).rows);
    return rows.map((r) => ({ id: r.id, direction: r.direction, origin: r.origin, type: r.message_type, text: text(r.text_content, pii), at: r.at, historical: r.is_historical, delivery: r.delivery_status }));
  });

  /* ───────── Rules & Smart Radar ───────── */
  app.get('/api/v1/rules', { preHandler: read('rules:read') }, async (req) =>
    withTenant(pool, authOf(req).tenantId, async (c) => (await c.query(
      `SELECT r.id, r.kind, r.name, r.description, r.status, r.source, r.updated_at, v.version, v.version_hash AS "versionHash", v.keyword_rule AS "keywordRule", v.definition, v.test_report AS "testReport", v.approved_at AS "approvedAt"
       FROM rules r LEFT JOIN rule_versions v ON v.id = r.current_version_id ORDER BY r.updated_at DESC`)).rows));

  app.post('/api/v1/rules/dry-run', { preHandler: write('rules:write'), config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = authOf(req);
    const body = z.object({ keywordRule: z.unknown(), definition: z.unknown(), text: z.string().min(1).max(2000), contact: z.object({ isBlocked: z.boolean().optional(), tags: z.array(z.string().max(40)).max(20).optional() }).optional() }).parse(req.body);
    const kr = validateKeywordRule(body.keywordRule, 'dry-run');
    if (!kr.ok) return reply.code(422).send({ error: 'INVALID_KEYWORD_RULE', details: kr.errors });
    const def = validateRuleDefinition(body.definition);
    if (!def.ok) return reply.code(422).send({ error: 'INVALID_RULE', details: def.errors });
    const tz: string = (await withTenant(pool, a.tenantId, (c) => c.query('SELECT timezone FROM tenants WHERE id = $1', [a.tenantId]))).rows[0]?.timezone ?? 'UTC';
    return dryRun({ keywordRule: kr.value, definition: def.rule, text: body.text, now: new Date(), timeZone: tz, ...(body.contact ? { contact: body.contact } : {}) });
  });

  const insertRule = async (c: PoolClient, a: { tenantId: string; userId: string }, r: { kind: 'KEYWORD' | 'RADAR'; name: string; description: string | null; source: 'HUMAN' | 'AI'; connectionIds: string[] | null; keywordRule: unknown; definition: unknown; report: unknown | null }) => {
    const hash = ruleVersionHash(r.keywordRule, r.definition);
    const rule = (await c.query(`INSERT INTO rules (tenant_id, kind, name, description, status, source, connection_ids, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [a.tenantId, r.kind, r.name, r.description, r.kind === 'RADAR' ? 'TESTING' : 'DRAFT', r.source, r.connectionIds, a.userId])).rows[0];
    const ver = (await c.query(`INSERT INTO rule_versions (tenant_id, rule_id, version, keyword_rule, definition, version_hash, test_report, created_by) VALUES ($1,$2,1,$3,$4,$5,$6,$7) RETURNING id`,
      [a.tenantId, rule.id, JSON.stringify(r.keywordRule), JSON.stringify(r.definition), hash, r.report ? JSON.stringify(r.report) : null, a.userId])).rows[0];
    await c.query('UPDATE rules SET current_version_id = $2 WHERE id = $1', [rule.id, ver.id]);
    await audit(c, a.tenantId, a.userId, 'RULE_CREATED', 'rule', rule.id, { kind: r.kind, source: r.source });
    return { id: rule.id as string, versionHash: hash };
  };

  app.post('/api/v1/rules', { preHandler: write('rules:write') }, async (req, reply) => {
    const a = authOf(req);
    const body = z.object({
      kind: z.enum(['KEYWORD', 'RADAR']).default('KEYWORD'), name: z.string().trim().min(2).max(120), description: z.string().trim().max(500).optional(),
      keywordRule: z.unknown(), definition: z.unknown(), testCases: z.array(CardCase).max(40).optional(), connectionIds: z.array(z.uuid()).max(50).optional(),
    }).parse(req.body);
    const kr = validateKeywordRule(body.keywordRule, 'pending');
    if (!kr.ok) return reply.code(422).send({ error: 'INVALID_KEYWORD_RULE', details: kr.errors });
    const def = validateRuleDefinition(body.definition);
    if (!def.ok) return reply.code(422).send({ error: 'INVALID_RULE', details: def.errors });
    const report = body.testCases?.length ? runDraftTests(kr.value, body.testCases) : null;
    const created = await withTenant(pool, a.tenantId, (c) => insertRule(c, a, { kind: body.kind, name: body.name, description: body.description ?? null, source: 'HUMAN', connectionIds: body.connectionIds ?? null, keywordRule: kr.value, definition: def.rule, report }));
    return { ...created, report };
  });

  /** Smart Radar step 1: the model only DRAFTS; nothing is saved or activated here. */
  app.post('/api/v1/radar/draft', { preHandler: write('radar:draft'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!ai) return reply.code(503).send({ error: 'AI_NOT_CONFIGURED' });
    const body = z.object({ description: z.string().trim().min(5).max(2000), examples: z.array(z.string().max(500)).max(10).optional() }).parse(req.body);
    try {
      const d = await draftRadarRule(ai, { description: body.description, ...(body.examples ? { examples: body.examples } : {}), ruleId: 'draft' });
      return { draft: d.draft, report: d.report, injectionSignals: d.injectionSignals };
    } catch (e) {
      if (e instanceof RadarDraftError) return reply.code(422).send({ error: 'INVALID_MODEL_OUTPUT', details: e.details });
      return reply.code(503).send({ error: 'AI_UNAVAILABLE' });
    }
  });

  /** Step 2: save the (re-validated) draft as a TESTING radar authored by AI. It still needs a human to activate it. */
  app.post('/api/v1/radar', { preHandler: write('radar:draft') }, async (req, reply) => {
    const a = authOf(req);
    const body = z.object({ name: z.string().trim().min(2).max(120), draft: z.unknown() }).parse(req.body);
    const v = validateRuleDraft(body.draft);
    if (!v.ok) return reply.code(422).send({ error: 'INVALID_DRAFT', details: v.errors });
    const keywordRule = draftToKeywordRule(v.value, 'pending');
    const report = runDraftTests(keywordRule, v.value.testCases);
    const created = await withTenant(pool, a.tenantId, (c) => insertRule(c, a, {
      kind: 'RADAR', name: body.name, description: v.value.description, source: 'AI', connectionIds: null, keywordRule,
      definition: standardAlertRule(v.value.matchThreshold, v.value.suggestedPriority), report,
    }));
    return { ...created, report };
  });

  /** Activation: ADMIN only, on the EXACT version hash the reviewer saw; RADAR also passes the test gate. The DB trigger refuses ACTIVE without this approval. */
  app.post('/api/v1/rules/:id/activate', { preHandler: write('rules:activate') }, async (req, reply) => {
    const a = authOf(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const body = z.object({ versionHash: z.string().length(64) }).parse(req.body);
    return withTenant(pool, a.tenantId, async (c) => {
      const row = (await c.query(`SELECT r.kind, r.status, v.id AS vid, v.version_hash, v.test_report FROM rules r JOIN rule_versions v ON v.id = r.current_version_id WHERE r.id = $1 FOR UPDATE OF r`, [id])).rows[0];
      if (!row) return reply.code(404).send({ error: 'NOT_FOUND' });
      if (row.version_hash !== body.versionHash) return reply.code(409).send({ error: 'EDITED_AFTER_REVIEW' });
      if (row.kind === 'RADAR') {
        const gate = radarActivationGate({
          status: row.status, report: row.test_report ?? { results: [], passRate: 0, positives: 0, negatives: 0 },
          approval: { approverKind: 'HUMAN', approverUserId: a.userId, approvedVersionHash: body.versionHash }, currentVersionHash: row.version_hash, actorCanActivate: can(a.role, 'radar:activate'),
        });
        if (!gate.ok) return reply.code(422).send({ error: 'GATE_FAILED', reasons: gate.reasons });
      } else if (!['DRAFT', 'TESTING', 'PAUSED'].includes(row.status)) return reply.code(409).send({ error: 'BAD_STATE' });
      await c.query(`UPDATE rule_versions SET approver_kind = 'HUMAN', approved_by = $2, approved_at = now() WHERE id = $1`, [row.vid, a.userId]);
      await c.query(`UPDATE rules SET status = 'ACTIVE', updated_at = now() WHERE id = $1`, [id]);
      await audit(c, a.tenantId, a.userId, 'RULE_ACTIVATED', 'rule', id, { versionHash: body.versionHash });
      return { ok: true };
    });
  });

  app.post('/api/v1/rules/:id/pause', { preHandler: write('rules:write') }, async (req) => {
    const a = authOf(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    await withTenant(pool, a.tenantId, async (c) => { await c.query(`UPDATE rules SET status = 'PAUSED', updated_at = now() WHERE id = $1 AND status = 'ACTIVE'`, [id]); await audit(c, a.tenantId, a.userId, 'RULE_PAUSED', 'rule', id); });
    return { ok: true };
  });

  /* ───────── Outbound (compose + approvals) ───────── */
  app.post('/api/v1/outbound', { preHandler: write('conversations:write'), config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = authOf(req);
    const body = z.object({ conversationId: z.uuid(), content: z.unknown() }).parse(req.body);
    const conv = (await withTenant(pool, a.tenantId, (c) => c.query('SELECT connection_id, contact_id FROM conversations WHERE id = $1', [body.conversationId]))).rows[0];
    if (!conv) return reply.code(404).send({ error: 'NOT_FOUND' });
    const r = await requestOutbound({ repo: new PgOutboundRepo(pool, a.tenantId, keyring), clock: () => new Date(), templateLookup: templateLookupFrom(new PgTemplateRepo(pool, a.tenantId)) }, {
      tenantId: a.tenantId, connectionId: conv.connection_id, conversationId: body.conversationId, contactId: conv.contact_id,
      idempotencyKey: String(req.headers['idempotency-key'] ?? randomUUID()), content: body.content, origin: 'HUMAN', createdBy: a.userId,
    }); // template sends are validated against the registry synced from Meta (only APPROVED, exact param count)
    return r.ok ? r : reply.code(422).send({ error: 'INVALID_CONTENT', details: r.errors });
  });

  app.get('/api/v1/outbound', { preHandler: read('conversations:read') }, async (req) => {
    const a = authOf(req);
    const q = z.object({ status: z.enum(['PENDING_APPROVAL', 'APPROVED', 'QUEUED', 'SENT', 'FAILED', 'CANCELLED']).optional() }).parse(req.query);
    const pii = can(a.role, 'pii:read');
    const rows = await withTenant(pool, a.tenantId, async (c) => (await c.query(
      `SELECT id, status, origin, kind, content, body_sha256, last_error_code, attempts, created_at, sent_at FROM outbound_messages WHERE ($1::text IS NULL OR status = $1) ORDER BY created_at DESC LIMIT 100`, [q.status ?? null])).rows);
    return rows.map((r) => ({ id: r.id, status: r.status, origin: r.origin, kind: r.kind, contentSha256: r.body_sha256, lastErrorCode: r.last_error_code, attempts: r.attempts, createdAt: r.created_at, sentAt: r.sent_at,
      content: r.content?.kind === 'FREE_FORM' ? { ...r.content, text: text(r.content.text, pii) } : r.content }));
  });

  app.post('/api/v1/outbound/:id/approve', { preHandler: write('outbound:approve') }, async (req, reply) => {
    const a = authOf(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const body = z.object({ contentSha256Seen: z.string().length(64) }).parse(req.body);
    const r = await approveOutbound({ repo: new PgOutboundRepo(pool, a.tenantId, keyring) }, { id, approverUserId: a.userId, approverCan: can(a.role, 'outbound:approve'), contentSha256Seen: body.contentSha256Seen });
    await withTenant(pool, a.tenantId, (c) => audit(c, a.tenantId, a.userId, r.ok ? 'OUTBOUND_APPROVED' : 'OUTBOUND_APPROVAL_REJECTED', 'outbound_message', id, r.ok ? {} : { reason: r.reason }));
    return reply.code(r.ok ? 200 : 409).send(r);
  });

  app.post('/api/v1/outbound/:id/cancel', { preHandler: write('conversations:write') }, async (req) => {
    const a = authOf(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    await withTenant(pool, a.tenantId, async (c) => { await c.query(`UPDATE outbound_messages SET status = 'CANCELLED', updated_at = now() WHERE id = $1 AND status IN ('DRAFT','PENDING_APPROVAL','APPROVED')`, [id]); await audit(c, a.tenantId, a.userId, 'OUTBOUND_CANCELLED', 'outbound_message', id); });
    return { ok: true };
  });

  /* ───────── Settings + webhook endpoints ───────── */
  app.get('/api/v1/settings', { preHandler: read('connections:read') }, async (req) =>
    withTenant(pool, authOf(req).tenantId, async (c) => (await c.query('SELECT name, timezone, locale, outbound_enabled AS "outboundEnabled", ai_mode AS "aiMode", strict_qr AS "strictQr", retention_days AS "retentionDays" FROM tenants WHERE id = $1', [authOf(req).tenantId])).rows[0]));

  app.patch('/api/v1/settings', { preHandler: write('settings:write') }, async (req, reply) => {
    const a = authOf(req);
    const b = z.object({ timezone: z.string().refine(isTz).optional(), locale: z.enum(['ar', 'en']).optional(), aiMode: z.enum(['OFF', 'ON_MATCH']).optional(), retentionDays: z.number().int().min(7).max(3650).optional(), outboundEnabled: z.boolean().optional() }).strict().parse(req.body);
    if (b.outboundEnabled !== undefined && !can(a.role, 'outbound:enable')) return reply.code(403).send({ error: 'FORBIDDEN' });
    if (b.aiMode !== undefined && !can(a.role, 'ai:configure')) return reply.code(403).send({ error: 'FORBIDDEN' });
    const cols: Record<string, string> = { timezone: 'timezone', locale: 'locale', aiMode: 'ai_mode', retentionDays: 'retention_days', outboundEnabled: 'outbound_enabled' };
    const entries = Object.entries(b).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return { ok: true };
    await withTenant(pool, a.tenantId, async (c) => {
      await c.query(`UPDATE tenants SET ${entries.map(([k], i) => `${cols[k]} = $${i + 2}`).join(', ')} WHERE id = $1`, [a.tenantId, ...entries.map(([, v]) => v)]);
      await audit(c, a.tenantId, a.userId, 'SETTINGS_CHANGED', 'tenant', a.tenantId, { keys: entries.map(([k]) => k) }); // keys only, never values
    });
    return { ok: true };
  });

  app.get('/api/v1/webhook-endpoints', { preHandler: read('settings:write') }, async (req) =>
    withTenant(pool, authOf(req).tenantId, async (c) => (await c.query('SELECT id, url, enabled, validated_at AS "validatedAt", created_at AS "createdAt" FROM webhook_endpoints ORDER BY created_at DESC')).rows));

  app.post('/api/v1/webhook-endpoints', { preHandler: write('settings:write'), config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = authOf(req);
    const { url } = z.object({ url: z.string().url().max(500) }).parse(req.body);
    try { await assertSafeOutboundUrl(url, { resolve: resolveAll }); } catch (e) { if (e instanceof SsrfError) return reply.code(422).send({ error: 'UNSAFE_URL', code: e.code }); throw e; }
    const id = randomUUID();
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    const enc = encryptSecret(secret, keyring, `tenant:${a.tenantId}:webhook_endpoint:${id}:secret`);
    await withTenant(pool, a.tenantId, async (c) => {
      await c.query('INSERT INTO webhook_endpoints (id, tenant_id, url, secret_enc, validated_at, enabled) VALUES ($1,$2,$3,$4,now(),true)', [id, a.tenantId, url, JSON.stringify(enc)]);
      await audit(c, a.tenantId, a.userId, 'WEBHOOK_ENDPOINT_CREATED', 'webhook_endpoint', id);
    });
    return { id, url, secret }; // the secret is shown ONCE; only the encrypted form is stored
  });

  app.delete('/api/v1/webhook-endpoints/:id', { preHandler: write('settings:write') }, async (req) => {
    const a = authOf(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    await withTenant(pool, a.tenantId, async (c) => { await c.query('DELETE FROM webhook_endpoints WHERE id = $1', [id]); await audit(c, a.tenantId, a.userId, 'WEBHOOK_ENDPOINT_DELETED', 'webhook_endpoint', id); });
    return { ok: true };
  });

  /* ───────── Audit + system health ───────── */
  app.get('/api/v1/audit', { preHandler: read('audit:read') }, async (req) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(req.query);
    return withTenant(pool, authOf(req).tenantId, async (c) => (await c.query('SELECT id, action, entity, entity_id AS "entityId", metadata, created_at AS "createdAt" FROM audit_logs ORDER BY created_at DESC LIMIT $1', [limit])).rows);
  });

  app.get('/api/v1/system/status', { preHandler: read('system:monitor') }, async (req) => {
    const a = authOf(req);
    const conns = await withTenant(pool, a.tenantId, async (c) => (await c.query('SELECT id, status, display_phone_number AS "displayPhoneNumber", last_event_at AS "lastEventAt", history_sync_state AS "historySync", last_error_code AS "lastErrorCode" FROM whatsapp_connections ORDER BY created_at DESC')).rows);
    const workers = Number((await pool.query(`SELECT count(*)::int AS n FROM worker_heartbeats WHERE beat_at > now() - interval '60 seconds'`)).rows[0].n);
    const ob = (await pool.query(`SELECT count(*)::int AS n, COALESCE(extract(epoch FROM now() - min(available_at)), 0)::int AS oldest FROM outbox_events WHERE status = 'PENDING'`)).rows[0];
    return { connections: conns, workersAlive: workers, outbox: { pending: ob.n, oldestSeconds: ob.oldest } }; // platform-wide aggregates only: no other tenant's data
  });
}
