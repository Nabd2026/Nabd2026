-- NABD AI v2 · 0004 security: Row-Level Security, least-privilege role, SECURITY DEFINER resolvers
--
-- DEPLOYMENT RULE: migrations run as the OWNER role; the application connects as `nabd_app` (NOT owner, NOT superuser, NOT BYPASSRLS).
-- A superuser/owner connection silently bypasses RLS: on Railway create a dedicated login role (see docs/DATABASE.md).

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'nabd_app') THEN CREATE ROLE nabd_app NOLOGIN; END IF;
END $$;

-- Tenant isolation: the app sets `SELECT set_config('app.tenant_id', '<uuid>', true)` at the start of every transaction.
-- (ENABLE without FORCE on purpose: the owner-run SECURITY DEFINER resolvers below must be able to look across tenants.)
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users', 'sessions', 'whatsapp_connections', 'connection_attempts', 'contacts', 'contact_identities', 'conversations', 'messages',
    'message_status_events', 'consent_events', 'rules', 'rule_versions', 'message_matches', 'action_executions', 'live_cards',
    'notifications', 'message_templates', 'ai_provider_configs', 'ai_results', 'outbound_messages', 'cost_ledger', 'webhook_endpoints'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_read ON audit_logs FOR SELECT USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY audit_write ON audit_logs FOR INSERT WITH CHECK (tenant_id IS NULL OR tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenants USING (id = nullif(current_setting('app.tenant_id', true), '')::uuid);

GRANT USAGE ON SCHEMA public TO nabd_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO nabd_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO nabd_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nabd_app;
REVOKE UPDATE, DELETE ON audit_logs, consent_events, message_status_events FROM nabd_app;   -- append-only evidence

-- Pre-tenant lookups (the app cannot know the tenant yet). Exposed as functions, not as table access.
CREATE FUNCTION resolve_connection_by_phone_number_id(p_phone_number_id text)
RETURNS TABLE (id uuid, tenant_id uuid, waba_id text, phone_number_id text, status text, account_type text, display_phone_number text, timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.id, c.tenant_id, c.waba_id, c.phone_number_id, c.status, c.account_type, c.display_phone_number, t.timezone
  FROM whatsapp_connections c JOIN tenants t ON t.id = c.tenant_id
  WHERE c.phone_number_id = p_phone_number_id
  ORDER BY (c.status IN ('DISCONNECTED', 'CANCELLED', 'EXPIRED', 'FAILED')) ASC, c.created_at DESC LIMIT 1
$$;

CREATE FUNCTION resolve_connection_by_waba_id(p_waba_id text)
RETURNS TABLE (id uuid, tenant_id uuid, waba_id text, phone_number_id text, status text, account_type text, display_phone_number text, timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.id, c.tenant_id, c.waba_id, c.phone_number_id, c.status, c.account_type, c.display_phone_number, t.timezone
  FROM whatsapp_connections c JOIN tenants t ON t.id = c.tenant_id
  WHERE c.waba_id = p_waba_id
  ORDER BY (c.status IN ('DISCONNECTED', 'CANCELLED', 'EXPIRED', 'FAILED')) ASC, c.created_at DESC LIMIT 1
$$;

CREATE FUNCTION auth_lookup_user(p_email text)
RETURNS TABLE (id uuid, tenant_id uuid, password_hash text, role text, is_active boolean, failed_logins integer, locked_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.tenant_id, u.password_hash, u.role, u.is_active, u.failed_logins, u.locked_until FROM users u WHERE lower(u.email) = lower(p_email)
$$;

CREATE FUNCTION auth_lookup_session(p_token_hash bytea)
RETURNS TABLE (session_id uuid, tenant_id uuid, user_id uuid, role text, is_active boolean, expires_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.id, s.tenant_id, s.user_id, u.role, u.is_active, s.expires_at, s.revoked_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = p_token_hash
$$;

CREATE FUNCTION auth_record_login(p_user_id uuid, p_success boolean, p_max_failures integer DEFAULT 5, p_lock_minutes integer DEFAULT 15)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE users SET
    failed_logins = CASE WHEN p_success THEN 0 ELSE failed_logins + 1 END,
    locked_until  = CASE WHEN p_success THEN NULL WHEN failed_logins + 1 >= p_max_failures THEN now() + make_interval(mins => p_lock_minutes) ELSE locked_until END,
    last_login_at = CASE WHEN p_success THEN now() ELSE last_login_at END
  WHERE id = p_user_id
$$;

CREATE FUNCTION list_tenants_for_retention() RETURNS TABLE (id uuid, retention_days integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT t.id, t.retention_days FROM tenants t $$;

-- Cross-tenant work queues for background workers (the worker has no tenant until it claims a row). Claim = lease, never a long lock.
CREATE FUNCTION claim_due_outbound(p_limit integer) RETURNS TABLE (id uuid, tenant_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH due AS (
    SELECT o.id FROM outbound_messages o
    WHERE (o.status = 'APPROVED' OR (o.status = 'QUEUED' AND o.next_attempt_at IS NOT NULL AND o.next_attempt_at <= now()))
      AND (o.leased_until IS NULL OR o.leased_until <= now())
    ORDER BY o.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
  UPDATE outbound_messages o SET leased_until = now() + interval '5 minutes' FROM due WHERE o.id = due.id RETURNING o.id, o.tenant_id
$$;

-- A send that was marked in flight but never finished is AMBIGUOUS (it may or may not have reached the customer): surface it, never resend blindly.
CREATE FUNCTION fail_stuck_outbound(p_older interval) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH u AS (UPDATE outbound_messages SET status = 'FAILED', last_error_code = 'AMBIGUOUS_SEND', updated_at = now()
             WHERE status = 'QUEUED' AND next_attempt_at IS NULL AND updated_at < now() - p_older RETURNING 1)
  SELECT count(*)::integer FROM u
$$;

CREATE FUNCTION claim_queued_actions(p_type text, p_limit integer)
RETURNS TABLE (id uuid, tenant_id uuid, match_id uuid, params jsonb, attempts integer)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH due AS (
    SELECT a.id FROM action_executions a
    WHERE a.type = p_type AND a.status = 'QUEUED' AND (a.next_attempt_at IS NULL OR a.next_attempt_at <= now()) AND (a.leased_until IS NULL OR a.leased_until <= now())
    ORDER BY a.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
  UPDATE action_executions a SET leased_until = now() + interval '2 minutes' FROM due WHERE a.id = due.id RETURNING a.id, a.tenant_id, a.match_id, a.params, a.attempts
$$;

CREATE FUNCTION purge_audit_logs(p_older_than interval) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n bigint;
BEGIN
  PERFORM set_config('nabd.allow_audit_purge', 'on', true);
  DELETE FROM audit_logs WHERE created_at < now() - p_older_than;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION resolve_connection_by_phone_number_id(text), resolve_connection_by_waba_id(text), auth_lookup_user(text),
  auth_lookup_session(bytea), auth_record_login(uuid, boolean, integer, integer), purge_audit_logs(interval), list_tenants_for_retention(),
  claim_due_outbound(integer), fail_stuck_outbound(interval), claim_queued_actions(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_connection_by_phone_number_id(text), resolve_connection_by_waba_id(text), auth_lookup_user(text),
  auth_lookup_session(bytea), auth_record_login(uuid, boolean, integer, integer), purge_audit_logs(interval), list_tenants_for_retention(),
  claim_due_outbound(integer), fail_stuck_outbound(interval), claim_queued_actions(text, integer) TO nabd_app;
