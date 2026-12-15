import {
  contentSha256, decryptSecret, type Envelope, type Keyring, type NewOutbound, type OutboundPatch, type OutboundRecord, type OutboundRepo, type SendContext,
} from '@nabd/core';
import { withTenant, type Pool } from './pg.ts';

const PATCH_COLS: Record<keyof OutboundPatch, string> = {
  conversationId: 'conversation_id', connectionId: 'connection_id', contactId: 'contact_id', idempotencyKey: 'idempotency_key', content: 'content', origin: 'origin',
  templateCategory: 'template_category', templateApproved: 'template_approved', status: 'status', approvedBy: 'approved_by', approvedContentSha256: 'approved_content_sha256',
  attempts: 'attempts', nextAttemptAt: 'next_attempt_at', providerMessageId: 'provider_message_id', lastErrorCode: 'last_error_code', createdBy: 'created_by', estimatedCostMinor: 'estimated_cost_minor',
};
const MUTABLE: ReadonlySet<string> = new Set(['status', 'approvedBy', 'approvedContentSha256', 'attempts', 'nextAttemptAt', 'providerMessageId', 'lastErrorCode']); // content/ids are immutable after creation

export class PgOutboundRepo implements OutboundRepo {
  readonly #pool: Pool;
  readonly #tenantId: string;
  readonly #keyring: Keyring;
  constructor(pool: Pool, tenantId: string, keyring: Keyring) { this.#pool = pool; this.#tenantId = tenantId; this.#keyring = keyring; }

  async create(r: NewOutbound) {
    return withTenant(this.#pool, this.#tenantId, async (c) => {
      const ins = await c.query(
        `INSERT INTO outbound_messages (tenant_id, connection_id, conversation_id, contact_id, idempotency_key, kind, template_name, template_category, template_approved,
           origin, content, body_sha256, status, created_by, estimated_cost_minor)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
        [r.tenantId, r.connectionId, r.conversationId, r.contactId, r.idempotencyKey, r.content.kind, r.content.kind === 'TEMPLATE' ? r.content.name : null, r.templateCategory,
          r.templateApproved, r.origin, JSON.stringify(r.content), contentSha256(r.content), r.status, r.createdBy, r.estimatedCostMinor]);
      if (ins.rows[0]) return { id: ins.rows[0].id as string, duplicate: false };
      return { id: (await c.query('SELECT id FROM outbound_messages WHERE idempotency_key = $1', [r.idempotencyKey])).rows[0].id as string, duplicate: true };
    });
  }

  async get(id: string): Promise<OutboundRecord | null> {
    const x = (await withTenant(this.#pool, this.#tenantId, (c) => c.query('SELECT * FROM outbound_messages WHERE id = $1', [id]))).rows[0];
    return x ? {
      id: x.id, tenantId: x.tenant_id, connectionId: x.connection_id, conversationId: x.conversation_id, contactId: x.contact_id, idempotencyKey: x.idempotency_key,
      content: x.content, origin: x.origin, templateCategory: x.template_category, templateApproved: x.template_approved, status: x.status, approvedBy: x.approved_by,
      approvedContentSha256: x.approved_content_sha256, attempts: x.attempts, nextAttemptAt: x.next_attempt_at, providerMessageId: x.provider_message_id,
      lastErrorCode: x.last_error_code, createdBy: x.created_by, estimatedCostMinor: x.estimated_cost_minor,
    } : null;
  }

  async update(id: string, patch: OutboundPatch): Promise<void> {
    const entries = Object.entries(patch).filter(([k, v]) => v !== undefined && MUTABLE.has(k));
    if (entries.length === 0) return;
    const sets = entries.map(([k], i) => `${PATCH_COLS[k as keyof OutboundPatch]} = $${i + 2}`);
    if (patch.status === 'SENT') sets.push('sent_at = now()');
    await withTenant(this.#pool, this.#tenantId, (c) => c.query(`UPDATE outbound_messages SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [id, ...entries.map(([, v]) => v)]));
  }

  async context(rec: OutboundRecord): Promise<SendContext | null> {
    return withTenant(this.#pool, this.#tenantId, async (c) => {
      const x = (await c.query(
        `SELECT cn.status AS conn_status, cn.account_type, cn.phone_number_id, cn.access_token_enc, t.outbound_enabled, ct.is_blocked, ct.marketing_opt_in, cv.last_customer_inbound_at
         FROM whatsapp_connections cn JOIN tenants t ON t.id = cn.tenant_id JOIN contacts ct ON ct.id = $2 JOIN conversations cv ON cv.id = $3 WHERE cn.id = $1`,
        [rec.connectionId, rec.contactId, rec.conversationId])).rows[0];
      if (!x) return null;
      const ids = (await c.query('SELECT kind, value, is_current FROM contact_identities WHERE contact_id = $1 ORDER BY first_seen_at DESC', [rec.contactId])).rows;
      const pick = (k: string): string | null => ids.find((r) => r.kind === k && r.is_current)?.value ?? ids.find((r) => r.kind === k)?.value ?? null;
      const sent = (await c.query(`SELECT count(*)::int AS n FROM outbound_messages WHERE connection_id = $1 AND status = 'SENT' AND sent_at > now() - interval '1 second'`, [rec.connectionId])).rows[0].n as number;
      let token: string | null = null;
      try { token = x.access_token_enc ? decryptSecret(x.access_token_enc as Envelope, this.#keyring, `tenant:${rec.tenantId}:connection:${rec.connectionId}:access_token`) : null; } catch { token = null; }
      return {
        connection: { status: x.conn_status, isCoexistence: x.account_type === 'WHATSAPP_BUSINESS_APP_COEXISTENCE', phoneNumberId: x.phone_number_id, accessToken: token },
        recipient: {
          identity: { phone: pick('PHONE'), bsuid: pick('BSUID'), parentBsuid: pick('PARENT_BSUID'), username: null, displayName: null },
          isBlocked: x.is_blocked, marketingOptIn: x.marketing_opt_in, lastCustomerInboundAt: x.last_customer_inbound_at,
        },
        tenantOutboundEnabled: x.outbound_enabled, preferBsuid: false, sentLastSecond: sent,
      };
    });
  }
}

/** Cross-tenant work queue used ONLY by the worker (SECURITY DEFINER functions return ids; all real work then runs under withTenant). */
export class PgOutboundSystem {
  readonly #pool: Pool;
  constructor(pool: Pool) { this.#pool = pool; }
  async claimDue(limit: number): Promise<{ id: string; tenantId: string }[]> {
    return (await this.#pool.query('SELECT * FROM claim_due_outbound($1)', [limit])).rows.map((r) => ({ id: r.id as string, tenantId: r.tenant_id as string }));
  }
  async failStuck(minutes: number): Promise<number> {
    return Number((await this.#pool.query('SELECT fail_stuck_outbound(make_interval(mins => $1)) AS n', [minutes])).rows[0].n);
  }
}
