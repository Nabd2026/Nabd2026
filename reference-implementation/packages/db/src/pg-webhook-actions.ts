import { decryptSecret, type Envelope, type Keyring } from '@nabd/core';
import { withTenant, type Pool } from './pg.ts';

export type WebhookJob = { id: string; tenantId: string; matchId: string; endpointId: string | null; attempts: number };
export type WebhookTarget = { url: string; secret: string; cardId: string | null; priority: string | null; intent: string | null; conversationId: string | null };

/** NOTIFY_WEBHOOK delivery queue (rows written as QUEUED by PgDomainStore.executeAction). Payloads carry NO message text by default. */
export class PgWebhookActions {
  readonly #pool: Pool;
  readonly #keyring: Keyring;
  constructor(pool: Pool, keyring: Keyring) { this.#pool = pool; this.#keyring = keyring; }

  async claim(limit: number): Promise<WebhookJob[]> {
    const r = await this.#pool.query(`SELECT * FROM claim_queued_actions('NOTIFY_WEBHOOK', $1)`, [limit]);
    return r.rows.map((x) => ({ id: x.id, tenantId: x.tenant_id, matchId: x.match_id, endpointId: (x.params?.endpointId as string | undefined) ?? null, attempts: x.attempts }));
  }

  async target(job: WebhookJob): Promise<WebhookTarget | null> {
    if (!job.endpointId) return null;
    return withTenant(this.#pool, job.tenantId, async (c) => {
      const ep = (await c.query('SELECT url, secret_enc, enabled, validated_at FROM webhook_endpoints WHERE id = $1', [job.endpointId])).rows[0];
      if (!ep || !ep.enabled || !ep.validated_at) return null;
      const card = (await c.query('SELECT id, priority, intent, conversation_id FROM live_cards WHERE match_id = $1', [job.matchId])).rows[0];
      const secret = decryptSecret(ep.secret_enc as Envelope, this.#keyring, `tenant:${job.tenantId}:webhook_endpoint:${job.endpointId}:secret`);
      return { url: ep.url, secret, cardId: card?.id ?? null, priority: card?.priority ?? null, intent: card?.intent ?? null, conversationId: card?.conversation_id ?? null };
    });
  }

  async finish(job: WebhookJob, result: { done: true } | { done: false; retryAt: Date | null; error: string }): Promise<void> {
    await withTenant(this.#pool, job.tenantId, (c) => c.query(
      `UPDATE action_executions SET status = $2, attempts = attempts + 1, next_attempt_at = $3, last_error = $4, leased_until = NULL WHERE id = $1`,
      [job.id, result.done ? 'DONE' : result.retryAt ? 'QUEUED' : 'FAILED', result.done ? null : result.retryAt, result.done ? null : result.error]));
  }
}
