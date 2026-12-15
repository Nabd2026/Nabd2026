// One-time first-tenant/first-admin setup. Run as the database owner, after migrations.
// Secrets are read only from environment variables and are never printed.
import pg from 'pg';
import { hashPassword } from '@nabd/core';

const need = (name) => {
  const value = process.env[name];
  if (!value || !value.trim()) throw new Error(`Missing required environment variable: ${name}`);
  return value;
};

const connectionString = need('MIGRATION_DATABASE_URL');
const tenantName = need('BOOTSTRAP_TENANT_NAME').trim();
const email = need('BOOTSTRAP_ADMIN_EMAIL').trim().toLowerCase();
const password = need('BOOTSTRAP_ADMIN_PASSWORD');
if (tenantName.length > 120) throw new Error('BOOTSTRAP_TENANT_NAME must be at most 120 characters');
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('BOOTSTRAP_ADMIN_EMAIL is invalid');
const passwordHash = await hashPassword(password);

const client = new pg.Client({ connectionString, application_name: 'nabd-bootstrap' });
await client.connect();
try {
  await client.query('SELECT pg_advisory_lock(727275)');
  await client.query('BEGIN');
  const counts = (await client.query(`SELECT
    (SELECT count(*)::int FROM tenants) AS tenants,
    (SELECT count(*)::int FROM users) AS users`)).rows[0];
  if (counts.tenants !== 0 || counts.users !== 0) {
    throw new Error('Bootstrap refused: database is not empty; refusing to create another initial administrator');
  }
  const tenant = (await client.query('INSERT INTO tenants (name) VALUES ($1) RETURNING id', [tenantName])).rows[0];
  const admin = (await client.query(
    `INSERT INTO users (tenant_id, email, password_hash, role)
     VALUES ($1, $2, $3, 'ADMIN') RETURNING id`, [tenant.id, email, passwordHash])).rows[0];
  await client.query(
    `INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity, entity_id, metadata)
     VALUES ($1, NULL, 'INITIAL_ADMIN_CREATED', 'tenant', $1::text, $2::jsonb)`,
    [tenant.id, JSON.stringify({ email })]);
  await client.query('COMMIT');
  console.log(JSON.stringify({ ok: true, tenantId: tenant.id, adminId: admin.id, email }));
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  throw error;
} finally {
  await client.query('SELECT pg_advisory_unlock(727275)').catch(() => undefined);
  await client.end();
}
