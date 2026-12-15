import { randomUUID } from 'node:crypto';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { GraphClient, createAiFromEnv, dispatchOutboxOnce, parseKeyringFromEnv, processWebhookEvent, type JobQueue, type ProcessDeps, type TenantSettings } from '@nabd/core';
import { PgDomainStore, PgOutboxStore, PgWebhookEventStore, createPool, withTenant } from '@nabd/db';
import { outboundLoop, webhookLoop } from './jobs.ts';
import { runRetentionOnce } from './retention.ts';

const need = (k: string): string => { const v = process.env[k]; if (!v) throw new Error(`Missing environment variable: ${k}`); return v; };
const pool = createPool(need('WORKER_DATABASE_URL'), Number(process.env['DB_POOL_MAX'] ?? 10));
const redis = new Redis(need('REDIS_URL'), { maxRetriesPerRequest: null }); // required by BullMQ workers
const workerId = `worker-${randomUUID().slice(0, 8)}`;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const log = (level: 'info' | 'warn' | 'error', msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ level, msg, workerId, ...extra, t: new Date().toISOString() }));

const ai = createAiFromEnv(process.env); // AI is OPTIONAL: without a key the deterministic keyword/rules engine still works
const analyzer = ai?.analyzer;

const settingsCache = new Map<string, { at: number; v: TenantSettings }>();
async function settings(tenantId: string): Promise<TenantSettings> {
  const hit = settingsCache.get(tenantId);
  if (hit && Date.now() - hit.at < 30_000) return hit.v;
  const v = await withTenant(pool, tenantId, async (c) => {
    const r = (await c.query('SELECT outbound_enabled, ai_mode FROM tenants WHERE id = $1', [tenantId])).rows[0];
    return { outboundEnabled: r?.outbound_enabled ?? false, aiMode: (r?.ai_mode ?? 'OFF') as TenantSettings['aiMode'] };
  });
  settingsCache.set(tenantId, { at: Date.now(), v });
  return v;
}

// PgDomainStore binds the tenant per resolved connection → one instance PER JOB.
const depsForJob = (): ProcessDeps => ({
  store: new PgDomainStore(pool), webhookEvents: new PgWebhookEventStore(pool), clock: () => new Date(), settings, ...(analyzer ? { analyzer } : {}),
});

const queues = new Map<string, Queue>();
const queue: JobQueue = {
  async enqueue(name, data, { jobId }) {
    let q = queues.get(name);
    if (!q) { q = new Queue(name, { connection: redis }); queues.set(name, q); }
    // jobId = outbox id → enqueue is idempotent (BullMQ ignores a duplicate id)
    await q.add('process', data, { jobId, attempts: 8, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: { age: 3600, count: 1000 }, removeOnFail: { age: 7 * 86_400 } });
  },
};

const worker = new Worker('webhook-process', async (job) => { await processWebhookEvent(depsForJob(), String(job.data['eventId'])); },
  { connection: redis, concurrency: Number(process.env['WORKER_CONCURRENCY'] ?? 8) });
worker.on('failed', (job, err) => log('warn', 'job failed', { jobId: job?.id, attempt: job?.attemptsMade, error: err.name }));
worker.on('error', (err) => log('error', 'worker error', { error: err.name }));

let stopping = false;
const outbox = new PgOutboxStore(pool);
const dispatcher = (async () => {
  while (!stopping) {
    try { const r = await dispatchOutboxOnce({ outbox, queue, now: () => new Date() }); if (r.claimed === 0) await sleep(1000); }
    catch (e) { log('error', 'outbox dispatch failed', { error: e instanceof Error ? e.name : 'UNKNOWN' }); await sleep(2000); }
  }
})();

// Outbound sending + webhook delivery need the Meta app credentials and the encryption keys (optional: the inbound pipeline runs without them).
const meta = { id: process.env['META_APP_ID'], secret: process.env['META_APP_SECRET'], version: process.env['META_GRAPH_API_VERSION'] ?? 'v26.0' };
const canSend = Boolean(meta.id && meta.secret && process.env['ENCRYPTION_KEYS']);
const keyring = process.env['ENCRYPTION_KEYS'] ? parseKeyringFromEnv(process.env) : null;
const background: Promise<void>[] = [];
if (keyring) background.push(webhookLoop({ pool, keyring, log, stopping: () => stopping }));
if (canSend && keyring) background.push(outboundLoop({ pool, keyring, log, stopping: () => stopping, graph: new GraphClient({ version: meta.version, appId: meta.id!, appSecret: meta.secret! }) }));
else log('warn', 'outbound loop disabled (META_APP_ID/META_APP_SECRET/ENCRYPTION_KEYS missing)');

const beat = setInterval(() => {
  pool.query(`INSERT INTO worker_heartbeats (worker_id, role, info) VALUES ($1, 'worker', $2)
              ON CONFLICT (worker_id) DO UPDATE SET beat_at = now(), info = EXCLUDED.info`, [workerId, JSON.stringify({ ai: Boolean(analyzer), outbound: canSend })]).catch(() => undefined);
}, 15_000);
const retention = setInterval(() => { runRetentionOnce(pool).then((r) => log('info', 'retention run', r)).catch((e: Error) => log('error', 'retention failed', { error: e.name })); }, 3_600_000);

log('info', 'worker started', { ai: Boolean(analyzer) });
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    stopping = true;
    clearInterval(beat); clearInterval(retention);
    void Promise.all([worker.close(), dispatcher, ...background]).then(() => Promise.all([...queues.values()].map((q) => q.close()))).then(() => pool.end()).then(() => { redis.disconnect(); process.exit(0); });
  });
}
