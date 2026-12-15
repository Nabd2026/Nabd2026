import { backoffDelayMs } from '../resilience/index.ts';
import type { JobQueue, OutboxStore } from './ports.ts';

const QUEUE_BY_TOPIC: Record<string, string> = { 'webhook.received': 'webhook-process' };

export type DispatchResult = { claimed: number; dispatched: number; failed: number };

/**
 * Moves due outbox rows to the queue. `jobId = outbox id` makes enqueue idempotent (BullMQ ignores duplicate ids),
 * so a crash between enqueue and markDispatched can only cause a harmless re-enqueue.
 * If Redis is down the rows simply stay in Postgres and are retried with exponential backoff: NO event is lost.
 */
export async function dispatchOutboxOnce(deps: {
  outbox: OutboxStore; queue: JobQueue; now: () => Date; limit?: number; leaseMs?: number; baseMs?: number; maxMs?: number; rng?: () => number;
}): Promise<DispatchResult> {
  const now = deps.now();
  const rows = await deps.outbox.claimBatch(deps.limit ?? 50, deps.leaseMs ?? 30_000, now);
  const done: string[] = [];
  let failed = 0;
  for (const row of rows) {
    const queue = QUEUE_BY_TOPIC[row.topic];
    try {
      if (!queue) throw new Error(`UNKNOWN_TOPIC:${row.topic}`);
      await deps.queue.enqueue(queue, row.payload, { jobId: row.id });
      done.push(row.id);
    } catch (e) {
      failed++;
      const delay = backoffDelayMs(row.attempts + 1, { baseMs: deps.baseMs ?? 1000, maxMs: deps.maxMs ?? 300_000 }, deps.rng);
      await deps.outbox.markFailed(row.id, e instanceof Error ? e.message.slice(0, 200) : 'ENQUEUE_FAILED', new Date(now.getTime() + delay));
    }
  }
  if (done.length > 0) await deps.outbox.markDispatched(done, deps.now());
  return { claimed: rows.length, dispatched: done.length, failed };
}
