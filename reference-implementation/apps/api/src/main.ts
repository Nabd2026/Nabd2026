import { GraphClient, createAiFromEnv, parseKeyringFromEnv } from '@nabd/core';
import { Redis } from 'ioredis';
import { loadEnv } from './env.ts';
import { createPool } from '@nabd/db';
import { buildServer } from './server.ts';
import { LinkedDeviceManager } from './linked-devices.ts';

const env = loadEnv();
const pool = createPool(env.DATABASE_URL);
const keyring = parseKeyringFromEnv(process.env);
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: true });
await redis.connect().catch(() => undefined); // /ready reports Redis health; the API itself does not require Redis to accept webhooks

const app = await buildServer({
  env, pool, redis,
  // Direct linked-device QR does not require Meta credentials. Legacy Meta routes are gated in buildServer.
  graph: new GraphClient({ version: env.META_GRAPH_API_VERSION, appId: env.META_APP_ID ?? 'not-configured', appSecret: env.META_APP_SECRET ?? 'not-configured' }),
  keyring,
  linkedDevices: new LinkedDeviceManager(pool, keyring),
  ai: createAiFromEnv(process.env)?.router ?? null, // optional: Smart Radar drafting needs it, everything else works without
});
await app.listen({ port: env.PORT, host: '0.0.0.0' });

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => { void app.close().then(() => pool.end()).then(() => { redis.disconnect(); process.exit(0); }); });
}
