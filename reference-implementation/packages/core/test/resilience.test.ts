import test from 'node:test';
import assert from 'node:assert/strict';
import { CircuitBreaker, CircuitOpenError, backoffDelayMs, retry } from '../src/resilience/index.ts';

test('backoff: exponential with cap; full/equal jitter bounds are respected', () => {
  const none = (a: number) => backoffDelayMs(a, { baseMs: 500, maxMs: 4000, jitter: 'none' });
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(none), [500, 1000, 2000, 4000, 4000, 4000]);
  assert.equal(backoffDelayMs(3, { baseMs: 500, jitter: 'full' }, () => 0.5), 1000);
  assert.equal(backoffDelayMs(3, { baseMs: 500, jitter: 'full' }, () => 0), 0);
  assert.equal(backoffDelayMs(3, { baseMs: 500, jitter: 'equal' }, () => 0), 1000);
  assert.equal(backoffDelayMs(3, { baseMs: 500, jitter: 'equal' }, () => 0.999999), 1999);
});

test('retry: bounded, retries only retryable errors, records delays', async () => {
  const delays: number[] = [];
  const sleep = async (ms: number) => { delays.push(ms); };
  let calls = 0;
  const r = await retry(async (n) => { calls++; if (n < 3) throw new Error('boom'); return 'ok'; }, { attempts: 5, baseMs: 100, jitter: 'none', sleep });
  assert.equal(r, 'ok');
  assert.equal(calls, 3);
  assert.deepEqual(delays, [100, 200]);

  calls = 0;
  await assert.rejects(retry(async () => { calls++; throw new Error('fatal'); }, { attempts: 5, isRetryable: () => false, sleep }), /fatal/);
  assert.equal(calls, 1);

  calls = 0;
  await assert.rejects(retry(async () => { calls++; throw new Error('always'); }, { attempts: 3, jitter: 'none', sleep }), /always/);
  assert.equal(calls, 3);
});

test('circuit breaker: opens after threshold, rejects fast, half-open probe closes or re-opens', async () => {
  let t = 0;
  const cb = new CircuitBreaker({ failureThreshold: 2, openMs: 1000, now: () => t });
  const fail = async () => { throw new Error('x'); };
  await assert.rejects(cb.execute(fail), /x/);
  assert.equal(cb.state, 'CLOSED');
  await assert.rejects(cb.execute(fail), /x/);
  assert.equal(cb.state, 'OPEN');

  let called = false;
  await assert.rejects(cb.execute(async () => { called = true; }), CircuitOpenError);
  assert.equal(called, false);

  t = 1000;
  assert.equal(cb.state, 'HALF_OPEN');
  await assert.rejects(cb.execute(fail), /x/); // failed probe → OPEN again
  assert.equal(cb.state, 'OPEN');

  t = 2000;
  assert.equal(await cb.execute(async () => 'recovered'), 'recovered');
  assert.equal(cb.state, 'CLOSED');
  assert.deepEqual(cb.snapshot(), { state: 'CLOSED', failures: 0 });
});

test('circuit breaker: only one concurrent probe while half-open', async () => {
  let t = 0;
  const cb = new CircuitBreaker({ failureThreshold: 1, openMs: 10, halfOpenMax: 1, now: () => t });
  await assert.rejects(cb.execute(async () => { throw new Error('x'); }));
  t = 10;
  let release!: () => void;
  const probe = cb.execute(() => new Promise<string>((res) => { release = () => res('done'); }));
  await assert.rejects(cb.execute(async () => 'second'), CircuitOpenError);
  release();
  assert.equal(await probe, 'done');
  assert.equal(cb.state, 'CLOSED');
});
