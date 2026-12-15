import type { ActivationEvidence, AttemptRow, ConnectionPatch, ConnectionRepo, ConnectionRow } from '@nabd/core';
import { withTenant, type Pool } from './pg.ts';

/** Whitelist: patch keys are mapped to column names here, never interpolated from input. */
const COLS: Record<keyof ConnectionPatch, string> = {
  status: 'status', wabaId: 'waba_id', phoneNumberId: 'phone_number_id', businessId: 'business_id', displayPhoneNumber: 'display_phone_number',
  accessTokenEnc: 'access_token_enc', tokenExpiresAt: 'token_expires_at', webhookSubscribed: 'webhook_subscribed', webhookVerifiedAt: 'webhook_verified_at',
  apiCheckOkAt: 'api_check_ok_at', qrGate: 'qr_gate', historySyncState: 'history_sync_state', lastErrorCode: 'last_error_code',
};

export class PgConnectionRepo implements ConnectionRepo {
  readonly #pool: Pool;
  readonly #tenantId: string;
  constructor(pool: Pool, tenantId: string) { this.#pool = pool; this.#tenantId = tenantId; }

  async getAttempt(id: string): Promise<AttemptRow | null> {
    const r = (await withTenant(this.#pool, this.#tenantId, (c) => c.query('SELECT id, tenant_id, user_id, connection_id, expires_at, used_at FROM connection_attempts WHERE id = $1', [id]))).rows[0];
    return r ? { id: r.id, tenantId: r.tenant_id, userId: r.user_id, connectionId: r.connection_id, expiresAt: r.expires_at, usedAt: r.used_at } : null;
  }
  async consumeAttempt(id: string, now: Date): Promise<boolean> {
    const r = await withTenant(this.#pool, this.#tenantId, (c) => c.query('UPDATE connection_attempts SET used_at = $2 WHERE id = $1 AND used_at IS NULL RETURNING id', [id, now]));
    return r.rowCount === 1; // atomic single-use
  }
  async getConnection(id: string): Promise<ConnectionRow | null> {
    const r = (await withTenant(this.#pool, this.#tenantId, (c) => c.query('SELECT id, tenant_id, account_type, status, strict_qr FROM whatsapp_connections WHERE id = $1', [id]))).rows[0];
    return r ? { id: r.id, tenantId: r.tenant_id, accountType: r.account_type, status: r.status, strictQr: r.strict_qr } : null;
  }
  async patchConnection(id: string, patch: ConnectionPatch): Promise<void> {
    const entries = Object.entries(patch).filter(([k, v]) => v !== undefined && k in COLS);
    if (entries.length === 0) return;
    const sets = entries.map(([k], i) => `${COLS[k as keyof ConnectionPatch]} = $${i + 2}`);
    const values = entries.map(([k, v]) => (k === 'accessTokenEnc' ? (v === null ? null : JSON.stringify(v)) : v));
    await withTenant(this.#pool, this.#tenantId, (c) => c.query(`UPDATE whatsapp_connections SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [id, ...values]));
  }
  async getEvidence(connectionId: string): Promise<ActivationEvidence | null> {
    const r = (await withTenant(this.#pool, this.#tenantId, (c) => c.query(
      `SELECT account_type, strict_qr, qr_gate, access_token_enc IS NOT NULL AS authorized, phone_number_id IS NOT NULL AS phone_known,
              webhook_verified_at IS NOT NULL AS webhook_verified, webhook_subscribed, api_check_ok_at, first_event_at
       FROM whatsapp_connections WHERE id = $1`, [connectionId]))).rows[0];
    return r ? {
      accountType: r.account_type, strictQr: r.strict_qr, authorized: r.authorized, qrGate: r.qr_gate, phoneNumberKnown: r.phone_known,
      webhookVerified: r.webhook_verified, webhookSubscribed: r.webhook_subscribed, apiCheckOkAt: r.api_check_ok_at, firstEventOrOfficialVerificationAt: r.first_event_at,
    } : null;
  }
  async audit(a: { tenantId: string; action: string; entityId: string; metadata?: Record<string, unknown> }): Promise<void> {
    await withTenant(this.#pool, this.#tenantId, (c) => c.query(
      `INSERT INTO audit_logs (tenant_id, action, entity, entity_id, metadata) VALUES ($1, $2, 'connection', $3, $4)`, [a.tenantId, a.action, a.entityId, JSON.stringify(a.metadata ?? {})]));
  }
}
