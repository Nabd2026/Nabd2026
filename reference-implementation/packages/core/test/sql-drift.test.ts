import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ACCOUNT_TYPES, ACTION_TYPES, CONNECTION_STATUSES, OUTBOUND_STATUSES, PERMISSIONS, PRIORITIES, ROLES } from '../src/index.ts';

const dir = fileURLToPath(new URL('../../../db/migrations/', import.meta.url));
const sql = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(dir + f, 'utf8')).join('\n');

const block = (table: string): string => {
  const m = new RegExp(`CREATE TABLE ${table} \\(([\\s\\S]*?)\\n\\);`).exec(sql);
  assert.ok(m, `table ${table} not found`);
  return m[1]!;
};
/** IN-list of `<column> text … CHECK (<column> IN (...))` inside ONE table definition. */
const checkList = (table: string, column: string): string[] => {
  const latest = table === 'whatsapp_connections'
    ? new RegExp(`ADD CONSTRAINT\\s+whatsapp_connections_${column}_check\\s+CHECK\\s*\\(\\s*${column}\\s+IN\\s*\\(([^)]*)\\)`, 's').exec(sql)
    : null;
  const m = latest ?? new RegExp(`\\b${column}\\s+text[^,]*?CHECK\\s*\\(\\s*${column}\\s+IN\\s*\\(([^)]*)\\)`, 's').exec(block(table));
  assert.ok(m, `no CHECK list for ${table}.${column}`);
  return [...m[1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!);
};
const same = (a: readonly string[], b: readonly string[]) => assert.deepEqual([...a].sort(), [...b].sort());

test('schema/code drift guard: SQL CHECK lists equal the TypeScript unions', () => {
  same(checkList('whatsapp_connections', 'status'), CONNECTION_STATUSES);
  same(checkList('whatsapp_connections', 'account_type'), ACCOUNT_TYPES);
  same(checkList('users', 'role'), ROLES);
  same(checkList('action_executions', 'type'), ACTION_TYPES);
  same(checkList('live_cards', 'priority'), PRIORITIES);
  same(checkList('outbound_messages', 'status'), OUTBOUND_STATUSES);
});

test('SQL invariants that the application relies on are present', () => {
  assert.match(sql, /messenger_never_connectable/);
  assert.match(sql, /whatsapp_connections_phone_uq[\s\S]*WHERE phone_number_id IS NOT NULL/);
  assert.match(sql, /CONSTRAINT messages_provider_uq UNIQUE \(connection_id, provider_message_id\)/);
  assert.match(sql, /UNIQUE \(rule_id, message_id\)/);
  assert.match(sql, /idempotency_key\s+text NOT NULL UNIQUE/);
  assert.match(sql, /rules_require_human_approval/);
  assert.match(sql, /approval_is_human/);
  assert.match(sql, /audit_logs is append-only/);
  assert.match(sql, /FOR UPDATE SKIP LOCKED|outbox_due_idx/);
  // every tenant-owned table gets an RLS policy
  const tenantTables = [...sql.matchAll(/CREATE TABLE (\w+) \(([\s\S]*?)\n\);/g)].filter((m) => /tenant_id\s+uuid/.test(m[2]!)).map((m) => m[1]!);
  const rls = /FOREACH t IN ARRAY ARRAY\[([\s\S]*?)\]/.exec(sql)![1]!;
  const covered = new Set([...rls.matchAll(/'(\w+)'/g)].map((m) => m[1]!).concat(['audit_logs']));
  for (const t of tenantTables) assert.ok(covered.has(t), `table ${t} has tenant_id but no RLS policy`);
  assert.ok(PERMISSIONS.length > 10);
});

test('runtime database roles are separated and privileged worker functions are not executable by the API role', () => {
  assert.match(sql, /CREATE ROLE nabd_worker NOLOGIN/);
  assert.match(sql, /REVOKE ALL ON FUNCTION list_tenants_for_retention\(\), claim_due_outbound\(integer\)[\s\S]*FROM PUBLIC, nabd_app/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION list_tenants_for_retention\(\), claim_due_outbound\(integer\)[\s\S]*TO nabd_worker/);
  assert.match(sql, /GRANT SELECT, DELETE ON TABLE sessions TO nabd_worker/);
  assert.match(sql, /REVOKE CREATE ON SCHEMA public FROM PUBLIC/);
});

test('migration runner refuses to fall back to the application database credential', () => {
  const runner = readFileSync(fileURLToPath(new URL('../../../scripts/migrate.mjs', import.meta.url)), 'utf8');
  assert.match(runner, /const connectionString = process\.env\.MIGRATION_DATABASE_URL/);
  assert.match(runner, /MIGRATION_DATABASE_URL is required/);
  assert.doesNotMatch(runner, /MIGRATION_DATABASE_URL \?\? process\.env\.DATABASE_URL/);
});
