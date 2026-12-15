// Plain-SQL migration runner: ordered files, one transaction per file, advisory lock (safe with several replicas booting at once).
// Run with the OWNER role (MIGRATION_DATABASE_URL); the API and worker connect through separate restricted login roles.
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';

const dir = new URL('../db/migrations/', import.meta.url);
const connectionString = process.env.MIGRATION_DATABASE_URL;
if (!connectionString) throw new Error('MIGRATION_DATABASE_URL is required; refusing to run migrations with the application connection');
const client = new pg.Client({ connectionString, application_name: 'nabd-migrations' });
await client.connect();
try {
  await client.query('SELECT pg_advisory_lock(727274)');
  await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(file)) continue;
    console.log(`applying ${file}`);
    await client.query('BEGIN');
    try {
      await client.query(readFileSync(new URL(file, dir), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    }
  }
  console.log('migrations up to date');
} finally {
  await client.query('SELECT pg_advisory_unlock(727274)').catch(() => undefined);
  await client.end();
}
