-- NABD AI v2 · 0001 core · PostgreSQL 16+ (18 recommended)
-- Conventions: uuid PKs (gen_random_uuid is built in), timestamptz everywhere (UTC), tenant_id on every tenant-owned table.
-- CHECK constraints mirror the TypeScript unions in @nabd/core. packages/core/test/sql-drift.test.ts fails if they diverge.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE tenants (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL,
  timezone         text NOT NULL DEFAULT 'Asia/Riyadh',
  locale           text NOT NULL DEFAULT 'ar' CHECK (locale IN ('ar', 'en')),
  outbound_enabled boolean NOT NULL DEFAULT false,            -- outbound WhatsApp stays OFF until an ADMIN enables it
  ai_mode          text NOT NULL DEFAULT 'ON_MATCH' CHECK (ai_mode IN ('OFF', 'ON_MATCH')),
  strict_qr        boolean NOT NULL DEFAULT true,             -- QR-only edition: reject non-QR (OTP) completions
  retention_days   integer NOT NULL DEFAULT 365 CHECK (retention_days BETWEEN 7 AND 3650),
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email          text NOT NULL,
  password_hash  text NOT NULL,                               -- scrypt/argon2id string, never plaintext
  role           text NOT NULL CHECK (role IN ('ADMIN', 'OPERATOR', 'VIEWER')),
  is_active      boolean NOT NULL DEFAULT true,
  failed_logins  integer NOT NULL DEFAULT 0,
  locked_until   timestamptz,
  totp_secret_enc jsonb,                                      -- envelope-encrypted (see @nabd/core security/envelope)
  last_login_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
-- Email is intentionally unique across the whole product: auth_lookup_user(email) has no tenant selector.
-- This makes password login unambiguous across tenants; tenant membership is returned from the matched row.
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   bytea NOT NULL UNIQUE,                         -- SHA-256 of the opaque cookie token
  ip           inet,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);
CREATE INDEX sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE audit_logs (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      uuid REFERENCES tenants(id) ON DELETE CASCADE,  -- NULL = system event
  actor_user_id  uuid,
  action         text NOT NULL,
  entity         text NOT NULL,
  entity_id      text,
  metadata       jsonb NOT NULL DEFAULT '{}'::jsonb,              -- never put tokens, secrets or message bodies here
  ip             inet,
  correlation_id text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_tenant_time_idx ON audit_logs (tenant_id, created_at DESC);

-- Append-only: UPDATE/DELETE are rejected unless the retention function explicitly opens the gate for ONE transaction.
CREATE FUNCTION audit_logs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('nabd.allow_audit_purge', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'audit_logs is append-only';
END $$;
CREATE TRIGGER audit_logs_no_change BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_logs_guard();
