import { lookup } from 'node:dns/promises';
import { backoffDelayMs, deliverWebhook, dispatchOutbound, type GraphClient, type Keyring } from '@nabd/core';
import { PgOutboundRepo, PgOutboundSystem, PgWebhookActions, type Pool } from '@nabd/db';

type Log = (level: 'info' | 'warn' | 'error', msg: string, extra?: Record<string, unknown>) => void;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const resolveAll = async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((a) => a.address);

/** Sends approved outbound messages. At-most-once on ambiguous failures (see dispatchOutbound); stuck in-flight rows are surfaced as FAILED:AMBIGUOUS_SEND. */
export async function outboundLoop(o: { pool: Pool; graph: GraphClient; keyring: Keyring; log: Log; stopping: () => boolean }): Promise<void> {
  const sys = new PgOutboundSystem(o.pool);
  let lastJanitor = 0;
  while (!o.stopping()) {
    try {
      if (Date.now() - lastJanitor > 60_000) { lastJanitor = Date.now(); const n = await sys.failStuck(10); if (n > 0) o.log('warn', 'stuck outbound marked ambiguous', { n }); }
      const due = await sys.claimDue(20);
      for (const d of due) {
        const r = await dispatchOutbound({ repo: new PgOutboundRepo(o.pool, d.tenantId, o.keyring), graph: o.graph, clock: () => new Date() }, d.id);
        o.log(r.status === 'FAILED' ? 'warn' : 'info', 'outbound dispatched', { id: d.id, status: r.status, reason: 'reason' in r ? r.reason : undefined }); // never log content/recipient
      }
      if (due.length === 0) await sleep(1000);
    } catch (e) { o.log('error', 'outbound loop error', { error: e instanceof Error ? e.name : 'UNKNOWN' }); await sleep(2000); }
  }
}

/** Delivers NOTIFY_WEBHOOK actions: signed, SSRF re-checked on every attempt, no redirects, exponential retry up to 6 attempts. */
export async function webhookLoop(o: { pool: Pool; keyring: Keyring; log: Log; stopping: () => boolean }): Promise<void> {
  const q = new PgWebhookActions(o.pool, o.keyring);
  while (!o.stopping()) {
    try {
      const jobs = await q.claim(20);
      for (const job of jobs) {
        const t = await q.target(job);
        if (!t) { await q.finish(job, { done: false, retryAt: null, error: 'ENDPOINT_UNAVAILABLE' }); continue; }
        const r = await deliverWebhook({ url: t.url, secret: t.secret }, { id: `evt_${job.id}`, type: 'card.created', data: { cardId: t.cardId, priority: t.priority, intent: t.intent, conversationId: t.conversationId } }, { resolve: resolveAll });
        if (r.ok) await q.finish(job, { done: true });
        else await q.finish(job, { done: false, retryAt: r.retryable && job.attempts + 1 < 6 ? new Date(Date.now() + backoffDelayMs(job.attempts + 1, { baseMs: 5000, maxMs: 3_600_000 })) : null, error: r.reason });
      }
      if (jobs.length === 0) await sleep(2000);
    } catch (e) { o.log('error', 'webhook loop error', { error: e instanceof Error ? e.name : 'UNKNOWN' }); await sleep(3000); }
  }
}
