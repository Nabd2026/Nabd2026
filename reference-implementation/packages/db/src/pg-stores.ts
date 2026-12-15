import type { IngestStore, IngestTx, OutboxRow, OutboxStore, WebhookEventStore } from '@nabd/core';
import { withSystemTx, type Pool } from './pg.ts';

/** Gateway store: the event row and its outbox row commit together or not at all. */
export class PgIngestStore implements IngestStore {
  readonly #pool: Pool;
  constructor(pool: Pool) { this.#pool = pool; }

  withTransaction<T>(fn: (tx: IngestTx) => Promise<T>): Promise<T> {
    return withSystemTx(this.#pool, (c) => fn({
      insertWebhookEvent: async (e) => {
        const ins = await c.query(
          `INSERT INTO webhook_events (payload_sha256, raw_body, waba_ids, phone_number_ids, correlation_id, received_at)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (payload_sha256) DO NOTHING RETURNING id`,
          [e.payloadSha256, e.rawBody, e.wabaIds, e.phoneNumberIds, e.correlationId, e.receivedAt]);
        if (ins.rows[0]) return { id: ins.rows[0].id as string, duplicate: false };
        const ex = await c.query('SELECT id FROM webhook_events WHERE payload_sha256 = $1', [e.payloadSha256]);
        return { id: ex.rows[0].id as string, duplicate: true };
      },
      insertOutbox: async (o) => {
        await c.query('INSERT INTO outbox_events (topic, aggregate_id, payload, available_at) VALUES ($1, $2, $3, $4)',
          [o.topic, o.aggregateId, JSON.stringify(o.payload), o.availableAt]);
      },
    }));
  }
}

export class PgOutboxStore implements OutboxStore {
  readonly #pool: Pool;
  constructor(pool: Pool) { this.#pool = pool; }

  async claimBatch(limit: number, leaseMs: number, now: Date): Promise<OutboxRow[]> {
    const r = await this.#pool.query(
      `WITH due AS (
         SELECT id FROM outbox_events
         WHERE status = 'PENDING' AND available_at <= $3 AND (leased_until IS NULL OR leased_until <= $3)
         ORDER BY available_at LIMIT $1 FOR UPDATE SKIP LOCKED)
       UPDATE outbox_events o SET leased_until = $3::timestamptz + ($2 * interval '1 millisecond')
       FROM due WHERE o.id = due.id
       RETURNING o.id, o.topic, o.aggregate_id, o.payload, o.attempts`, [limit, leaseMs, now]);
    return r.rows.map((x) => ({ id: x.id, topic: x.topic, aggregateId: x.aggregate_id, payload: x.payload, attempts: x.attempts }));
  }
  async markDispatched(ids: string[], now: Date): Promise<void> {
    await this.#pool.query(`UPDATE outbox_events SET status = 'DISPATCHED', dispatched_at = $2, leased_until = NULL WHERE id = ANY($1::uuid[])`, [ids, now]);
  }
  async markFailed(id: string, error: string, nextAttemptAt: Date): Promise<void> {
    await this.#pool.query('UPDATE outbox_events SET attempts = attempts + 1, available_at = $3, leased_until = NULL, last_error = $2 WHERE id = $1', [id, error, nextAttemptAt]);
  }
}

export class PgWebhookEventStore implements WebhookEventStore {
  readonly #pool: Pool;
  constructor(pool: Pool) { this.#pool = pool; }

  async load(id: string) {
    const r = await this.#pool.query('SELECT id, raw_body, attempts FROM webhook_events WHERE id = $1', [id]);
    const x = r.rows[0];
    return x && x.raw_body !== null ? { id: x.id as string, rawBody: x.raw_body as string, attempts: x.attempts as number } : null;
  }
  async markProcessing(id: string): Promise<void> {
    await this.#pool.query(`UPDATE webhook_events SET status = 'PROCESSING', attempts = attempts + 1 WHERE id = $1`, [id]);
  }
  async markCompleted(id: string, summary: Record<string, unknown>): Promise<void> {
    await this.#pool.query(`UPDATE webhook_events SET status = 'COMPLETED', summary = $2, processed_at = now(), last_error = NULL WHERE id = $1`, [id, JSON.stringify(summary)]);
  }
  async markEventFailed(id: string, error: string, final: boolean): Promise<void> {
    await this.#pool.query('UPDATE webhook_events SET status = $2, last_error = $3 WHERE id = $1', [id, final ? 'FAILED' : 'RETRYING', error]);
  }
}
