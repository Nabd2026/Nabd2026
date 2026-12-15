import {
  normalizeText,
  type ActionExecution, type ActiveRule, type AnalysisOutcome, type ConnectionRef, type ConnectionStatus, type ContactIdentity,
  type ContactRef, type ConversationRef, type DomainStore, type NewMessage,
} from '@nabd/core';
import { withSystemTx, withTenant, type Pool, type PoolClient } from './pg.ts';

const EXTERNAL = new Set(['SEND_EMAIL', 'NOTIFY_WEBHOOK', 'SEND_WHATSAPP_MESSAGE']);
const DELIVERY = new Set(['sent', 'delivered', 'read', 'failed']);

/**
 * Postgres implementation of the DomainStore port. Every tenant-owned query runs in `withTenant` (RLS).
 * `#tenant` is bound when a connection is resolved: id-only methods (applyStatus, getMatch …) run under it.
 * VALIDATE with the shared contract: runDomainStoreConformance('Postgres', …) from '@nabd/core/testing'.
 */
export class PgDomainStore implements DomainStore {
  readonly #pool: Pool;
  #tenant: string | null = null;
  constructor(pool: Pool) { this.#pool = pool; }

  #t<T>(fn: (c: PoolClient) => Promise<T>, tenantId?: string): Promise<T> {
    const id = tenantId ?? this.#tenant;
    if (!id) throw new Error('PgDomainStore: no tenant bound (resolve a connection first)');
    return withTenant(this.#pool, id, fn);
  }

  #conn(row: Record<string, unknown> | undefined): ConnectionRef | null {
    if (!row) return null;
    this.#tenant = row['tenant_id'] as string;
    return {
      id: row['id'] as string, tenantId: row['tenant_id'] as string, wabaId: row['waba_id'] as string, phoneNumberId: row['phone_number_id'] as string,
      status: row['status'] as ConnectionStatus, isCoexistence: row['account_type'] === 'WHATSAPP_BUSINESS_APP_COEXISTENCE',
      displayPhoneNumber: (row['display_phone_number'] as string | null) ?? null, timezone: row['timezone'] as string,
    };
  }
  async findConnectionByPhoneNumberId(pn: string) { return this.#conn((await this.#pool.query('SELECT * FROM resolve_connection_by_phone_number_id($1)', [pn])).rows[0]); }
  async findConnectionByWabaId(w: string) { return this.#conn((await this.#pool.query('SELECT * FROM resolve_connection_by_waba_id($1)', [w])).rows[0]); }

  async #loadContact(c: PoolClient, id: string): Promise<ContactRef> {
    const ct = (await c.query('SELECT id, tenant_id, is_blocked, marketing_opt_in, tags, display_name, username FROM contacts WHERE id = $1', [id])).rows[0];
    const ids = (await c.query('SELECT kind, value, is_current FROM contact_identities WHERE contact_id = $1 ORDER BY first_seen_at DESC', [id])).rows;
    const pick = (k: string): string | null => ids.find((r) => r.kind === k && r.is_current)?.value ?? ids.find((r) => r.kind === k)?.value ?? null;
    return {
      id: ct.id, tenantId: ct.tenant_id, isBlocked: ct.is_blocked, marketingOptIn: ct.marketing_opt_in, tags: ct.tags,
      identity: { phone: pick('PHONE'), bsuid: pick('BSUID'), parentBsuid: pick('PARENT_BSUID'), username: ct.username, displayName: ct.display_name },
    };
  }

  async resolveContact(tenantId: string, identity: ContactIdentity, _now: Date) {
    this.#tenant = tenantId;
    return this.#t(async (c) => {
      const keys: [string, string][] = [];
      if (identity.bsuid) keys.push(['BSUID', identity.bsuid]);
      if (identity.phone) keys.push(['PHONE', identity.phone]);
      if (identity.parentBsuid) keys.push(['PARENT_BSUID', identity.parentBsuid]);
      const where = keys.map((_, i) => `(ci.kind = $${i * 2 + 2} AND ci.value = $${i * 2 + 3})`).join(' OR ');
      const found = keys.length === 0 ? [] : (await c.query(
        `SELECT ci.contact_id FROM contact_identities ci JOIN contacts ct ON ct.id = ci.contact_id
         WHERE ci.tenant_id = $1 AND (${where}) ORDER BY ct.created_at, ci.contact_id`, [tenantId, ...keys.flat()])).rows;
      let contactId: string;
      let created = false;
      if (found.length === 0) {
        contactId = (await c.query('INSERT INTO contacts (tenant_id, display_name, username) VALUES ($1, $2, $3) RETURNING id', [tenantId, identity.displayName, identity.username])).rows[0].id;
        created = true;
      } else {
        contactId = found[0].contact_id; // oldest wins; conflicts are flagged, never auto-merged
        await c.query('UPDATE contacts SET display_name = COALESCE($2, display_name), username = COALESCE($3, username), last_seen_at = now() WHERE id = $1', [contactId, identity.displayName, identity.username]);
      }
      for (const [kind, value] of keys) {
        await c.query('INSERT INTO contact_identities (tenant_id, kind, value, contact_id) VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id, kind, value) DO NOTHING', [tenantId, kind, value, contactId]);
      }
      if (identity.bsuid) await c.query(`UPDATE contact_identities SET is_current = (value = $3) WHERE tenant_id = $1 AND contact_id = $2 AND kind = 'BSUID'`, [tenantId, contactId, identity.bsuid]);
      return { contact: await this.#loadContact(c, contactId), created, conflict: new Set(found.map((f) => f.contact_id)).size > 1 };
    }, tenantId);
  }

  async upsertConversation(tenantId: string, connectionId: string, contactId: string, at: Date, touch: { customerInbound: boolean }): Promise<ConversationRef> {
    return this.#t(async (c) => {
      const r = await c.query(
        `INSERT INTO conversations (tenant_id, connection_id, contact_id, last_message_at, last_customer_inbound_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (connection_id, contact_id) DO UPDATE SET
           last_message_at = GREATEST(conversations.last_message_at, EXCLUDED.last_message_at),
           last_customer_inbound_at = GREATEST(conversations.last_customer_inbound_at, EXCLUDED.last_customer_inbound_at)
         RETURNING id, last_customer_inbound_at`, [tenantId, connectionId, contactId, at, touch.customerInbound ? at : null]);
      return { id: r.rows[0].id, tenantId, connectionId, contactId, lastCustomerInboundAt: r.rows[0].last_customer_inbound_at };
    }, tenantId);
  }

  async insertMessage(m: NewMessage) {
    return this.#t(async (c) => {
      const r = await c.query(
        `INSERT INTO messages (tenant_id, connection_id, conversation_id, contact_id, provider_message_id, direction, origin, message_type,
           text_content, text_normalized, provider_timestamp, received_at, is_historical, delivery_status, via_ad)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         ON CONFLICT (connection_id, provider_message_id) DO NOTHING RETURNING id`,
        [m.tenantId, m.connectionId, m.conversationId, m.contactId, m.providerMessageId, m.direction, m.origin, m.messageType, m.text,
          m.text ? normalizeText(m.text) : null, m.providerTimestamp, m.receivedAt, m.isHistorical, m.deliveryStatus, m.viaAd]);
      if (r.rows[0]) return { id: r.rows[0].id as string, duplicate: false };
      const ex = await c.query('SELECT id FROM messages WHERE connection_id = $1 AND provider_message_id = $2', [m.connectionId, m.providerMessageId]);
      return { id: ex.rows[0].id as string, duplicate: true };
    }, m.tenantId);
  }

  async applyStatus(connectionId: string, providerMessageId: string, status: string, at: Date | null,
    evidence?: { pricing: { billable: boolean | null; category: string | null; model: string | null } | null; errorCode: number | null }) {
    return this.#t(async (c) => {
      const tenantId = this.#tenant!;
      await c.query(
        `INSERT INTO message_status_events (tenant_id, connection_id, provider_message_id, status, provider_timestamp, pricing, error_code)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (connection_id, provider_message_id, status) DO NOTHING`,
        [tenantId, connectionId, providerMessageId, status, at, evidence?.pricing ? JSON.stringify(evidence.pricing) : null, evidence?.errorCode ?? null]);
      if (evidence?.pricing && (status === 'sent' || status === 'delivered')) {
        await c.query(
          `INSERT INTO cost_ledger (tenant_id, connection_id, provider_message_id, category, billable) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (connection_id, provider_message_id) DO UPDATE SET category = EXCLUDED.category, billable = EXCLUDED.billable`,
          [tenantId, connectionId, providerMessageId, evidence.pricing.category, evidence.pricing.billable]);
      }
      if (!DELIVERY.has(status)) return { applied: false };
      const r = await c.query(
        `UPDATE messages SET delivery_status = $3, delivery_status_at = $4
         WHERE connection_id = $1 AND provider_message_id = $2
           AND CASE WHEN $3 = 'failed' THEN delivery_status IS NULL OR delivery_status = 'sent' ELSE delivery_rank($3) > delivery_rank(delivery_status) END
         RETURNING id`, [connectionId, providerMessageId, status, at]);
      return { applied: r.rowCount === 1 };
    });
  }

  async loadActiveRules(tenantId: string, connectionId: string): Promise<ActiveRule[]> {
    return this.#t(async (c) => (await c.query(
      `SELECT r.id, r.name, r.kind, v.version, v.keyword_rule, v.definition
       FROM rules r JOIN rule_versions v ON v.id = r.current_version_id
       WHERE r.status = 'ACTIVE' AND (r.connection_ids IS NULL OR $1 = ANY(r.connection_ids))`, [connectionId])).rows.map((x) => ({
      id: x.id, name: x.name, radarId: x.kind === 'RADAR' ? x.id : null, version: x.version, keyword: { ...x.keyword_rule, id: x.id }, definition: x.definition,
    })), tenantId);
  }

  async getMatch(ruleId: string, messageId: string) {
    return this.#t(async (c) => {
      const r = await c.query('SELECT id, actions_completed FROM message_matches WHERE rule_id = $1 AND message_id = $2', [ruleId, messageId]);
      return r.rows[0] ? { id: r.rows[0].id as string, actionsCompleted: r.rows[0].actions_completed as boolean } : null;
    });
  }
  async recordMatch(m: { tenantId: string; ruleId: string; messageId: string; matchScore: number; matchType: string | null; explanation: string[] }) {
    return this.#t(async (c) => ({ id: (await c.query(
      `INSERT INTO message_matches (tenant_id, rule_id, message_id, match_score, match_type, explanation) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (rule_id, message_id) DO UPDATE SET rule_id = EXCLUDED.rule_id RETURNING id`,
      [m.tenantId, m.ruleId, m.messageId, m.matchScore, m.matchType, m.explanation])).rows[0].id as string }), m.tenantId);
  }
  async completeMatch(matchId: string): Promise<void> {
    await this.#t((c) => c.query('UPDATE message_matches SET actions_completed = true WHERE id = $1', [matchId]));
  }

  /** The idempotency row and the action's side effect commit in ONE transaction: a crash retries the whole action. */
  async executeAction(a: ActionExecution): Promise<void> {
    await this.#t(async (c) => {
      const status = a.mode === 'REQUEST_APPROVAL' ? 'PENDING_APPROVAL' : EXTERNAL.has(a.type) ? 'QUEUED' : 'DONE';
      const params = JSON.stringify({ priority: a.priority, tag: a.tag, userId: a.userId, templateId: a.templateId, endpointId: a.endpointId, intent: a.intent });
      const ins = await c.query(
        `INSERT INTO action_executions (tenant_id, idempotency_key, match_id, type, mode, status, params) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`, [a.tenantId, a.idempotencyKey, a.matchId, a.type, a.mode, status, params]);
      if (ins.rowCount === 0 || a.mode !== 'EXECUTE') return;
      switch (a.type) {
        case 'CREATE_LIVE_CARD':
          await c.query('INSERT INTO live_cards (tenant_id, conversation_id, message_id, match_id, priority, intent) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (match_id) DO NOTHING',
            [a.tenantId, a.conversationId, a.messageId, a.matchId, a.priority ?? 'MEDIUM', a.intent ?? null]);
          break;
        case 'CREATE_ALERT':
          await c.query(`INSERT INTO notifications (tenant_id, match_id, channel, priority) VALUES ($1,$2,'IN_APP',$3) ON CONFLICT DO NOTHING`, [a.tenantId, a.matchId, a.priority ?? 'MEDIUM']);
          break;
        case 'ADD_TAG':
          if (a.tag) await c.query('UPDATE contacts SET tags = array_append(tags, $2) WHERE id = $1 AND NOT ($2 = ANY(tags))', [a.contactId, a.tag]);
          break;
        case 'ASSIGN_CONVERSATION':
          if (a.userId) await c.query('UPDATE conversations SET assigned_user_id = $2 WHERE id = $1', [a.conversationId, a.userId]);
          break;
        default: break; // SAVE_RESULT: the match row IS the saved result · SEND_EMAIL / NOTIFY_WEBHOOK: delivered by the notification worker (status QUEUED)
      }
    }, a.tenantId);
  }

  async recordAiResult(r: { tenantId: string; messageId: string; ruleId: string; outcome: AnalysisOutcome }): Promise<void> {
    const { analysis, meta } = r.outcome;
    await this.#t((c) => c.query(
      `INSERT INTO ai_results (tenant_id, message_id, rule_id, provider, model, prompt_version, analysis, injection_signals, redaction_counts, input_tokens, output_tokens)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [r.tenantId, r.messageId, r.ruleId, meta.provider, meta.model, meta.promptVersion, JSON.stringify(analysis), meta.injectionSignals, JSON.stringify(meta.redactionCounts), meta.usage.inputTokens, meta.usage.outputTokens]), r.tenantId);
  }

  async setConnectionStatus(connectionId: string, status: ConnectionStatus, reason: string): Promise<void> {
    await this.#t(async (c) => {
      await c.query('UPDATE whatsapp_connections SET status = $2, updated_at = now() WHERE id = $1', [connectionId, status]);
      await c.query(`INSERT INTO audit_logs (tenant_id, action, entity, entity_id, metadata) VALUES ($1, 'CONNECTION_STATUS_CHANGED', 'connection', $2, $3)`, [this.#tenant, connectionId, JSON.stringify({ status, reason })]);
    });
  }
  async recordFirstEvent(connectionId: string, at: Date): Promise<void> {
    await this.#t((c) => c.query(
      `UPDATE whatsapp_connections SET first_event_at = COALESCE(first_event_at, $2), last_event_at = $2
       WHERE id = $1 AND (first_event_at IS NULL OR last_event_at IS NULL OR last_event_at < $2::timestamptz - interval '60 seconds')`, [connectionId, at]));
  }
  async setMarketingPreference(contactId: string, value: 'OPTED_IN' | 'OPTED_OUT'): Promise<void> {
    await this.#t(async (c) => {
      await c.query('UPDATE contacts SET marketing_opt_in = $2, marketing_opt_changed_at = now() WHERE id = $1', [contactId, value]);
      await c.query(`INSERT INTO consent_events (tenant_id, contact_id, category, value, source) VALUES ($1, $2, 'marketing_messages', $3, 'USER_PREFERENCE_WEBHOOK')`, [this.#tenant, contactId, value]);
    });
  }
  async recordHistorySync(connectionId: string, info: { declined: boolean; phase: number | null; chunkOrder: number | null; progress: number | null }): Promise<void> {
    await this.#t((c) => c.query(
      `UPDATE whatsapp_connections SET history_sync_progress = $3,
         history_sync_state = CASE WHEN $2 THEN 'DECLINED' WHEN COALESCE($3, 0) >= 100 THEN 'COMPLETE' ELSE 'IN_PROGRESS' END WHERE id = $1`, [connectionId, info.declined, info.progress]));
  }
  async appendAudit(a: { tenantId: string | null; action: string; entity: string; entityId: string | null; metadata: Record<string, unknown> }): Promise<void> {
    const sql = 'INSERT INTO audit_logs (tenant_id, action, entity, entity_id, metadata) VALUES ($1,$2,$3,$4,$5)';
    const args = [a.tenantId, a.action, a.entity, a.entityId, JSON.stringify(a.metadata)];
    if (a.tenantId) await this.#t((c) => c.query(sql, args), a.tenantId);
    else await withSystemTx(this.#pool, (c) => c.query(sql, args));
  }
}
