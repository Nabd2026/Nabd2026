import { withSystemTx, withTenant, type Pool } from '@nabd/db';

const RAW_BODY_DAYS = 14; // raw webhook payloads contain customer messages: keep only as long as replay/debugging needs
const BATCH = 5000;

/** Bounded, batched purges. Safe to run hourly; every statement is idempotent. Returns counts for the ops dashboard. */
export async function runRetentionOnce(pool: Pool): Promise<Record<string, number>> {
  const out: Record<string, number> = { rawBodies: 0, outbox: 0, sessions: 0, messages: 0, audit: 0 };

  await withSystemTx(pool, async (c) => {
    out['rawBodies'] = (await c.query(
      `WITH old AS (SELECT id FROM webhook_events WHERE raw_body IS NOT NULL AND status = 'COMPLETED' AND received_at < now() - make_interval(days => $1) LIMIT $2)
       UPDATE webhook_events w SET raw_body = NULL, raw_purged_at = now() FROM old WHERE w.id = old.id`, [RAW_BODY_DAYS, BATCH])).rowCount ?? 0;
    out['outbox'] = (await c.query(`DELETE FROM outbox_events WHERE status = 'DISPATCHED' AND dispatched_at < now() - interval '7 days'`)).rowCount ?? 0;
  });

  const tenants = (await pool.query('SELECT * FROM list_tenants_for_retention()')).rows as { id: string; retention_days: number }[];
  for (const t of tenants) {
    await withTenant(pool, t.id, async (c) => {
      out['messages'] = (out['messages'] ?? 0) + ((await c.query(
        `DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE received_at < now() - make_interval(days => $1) LIMIT $2)`, [t.retention_days, BATCH])).rowCount ?? 0);
      out['sessions'] = (out['sessions'] ?? 0) + ((await c.query(`DELETE FROM sessions WHERE expires_at < now() - interval '7 days'`)).rowCount ?? 0);
    });
  }
  out['audit'] = Number((await pool.query(`SELECT purge_audit_logs(interval '730 days') AS n`)).rows[0]?.n ?? 0);
  return out;
}
