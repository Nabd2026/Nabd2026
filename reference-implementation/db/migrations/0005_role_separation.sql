-- NABD AI v2 · 0005: separate API and worker database capabilities.
-- Run as the database owner. Create login roles separately (see docs/DATABASE.md).
-- The worker may claim cross-tenant jobs; the API must not be able to purge or claim them.

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'nabd_worker') THEN
    CREATE ROLE nabd_worker NOLOGIN;
  END IF;
END $$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO nabd_app, nabd_worker;

-- Bound privileged worker operations even if a worker credential is misused.
CREATE OR REPLACE FUNCTION claim_due_outbound(p_limit integer)
RETURNS TABLE (id uuid, tenant_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'invalid claim limit' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    WITH due AS (
      SELECT o.id FROM outbound_messages o
      WHERE (o.status = 'APPROVED' OR (o.status = 'QUEUED' AND o.next_attempt_at IS NOT NULL AND o.next_attempt_at <= now()))
        AND (o.leased_until IS NULL OR o.leased_until <= now())
      ORDER BY o.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
    UPDATE outbound_messages o SET leased_until = now() + interval '5 minutes'
    FROM due WHERE o.id = due.id RETURNING o.id, o.tenant_id;
END $$;

CREATE OR REPLACE FUNCTION fail_stuck_outbound(p_older interval) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n integer;
BEGIN
  IF p_older IS NULL OR p_older < interval '5 minutes' OR p_older > interval '1 day' THEN
    RAISE EXCEPTION 'invalid stuck-outbound interval' USING ERRCODE = '22023';
  END IF;
  WITH u AS (UPDATE outbound_messages SET status = 'FAILED', last_error_code = 'AMBIGUOUS_SEND', updated_at = now()
             WHERE status = 'QUEUED' AND next_attempt_at IS NULL AND updated_at < now() - p_older RETURNING 1)
  SELECT count(*)::integer INTO n FROM u;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION claim_queued_actions(p_type text, p_limit integer)
RETURNS TABLE (id uuid, tenant_id uuid, match_id uuid, params jsonb, attempts integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_type IS DISTINCT FROM 'NOTIFY_WEBHOOK' OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'invalid action claim request' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    WITH due AS (
      SELECT a.id FROM action_executions a
      WHERE a.type = p_type AND a.status = 'QUEUED' AND (a.next_attempt_at IS NULL OR a.next_attempt_at <= now())
        AND (a.leased_until IS NULL OR a.leased_until <= now())
      ORDER BY a.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
    UPDATE action_executions a SET leased_until = now() + interval '2 minutes'
    FROM due WHERE a.id = due.id RETURNING a.id, a.tenant_id, a.match_id, a.params, a.attempts;
END $$;

CREATE OR REPLACE FUNCTION purge_audit_logs(p_older_than interval) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n bigint;
BEGIN
  IF p_older_than IS NULL OR p_older_than < interval '730 days' THEN
    RAISE EXCEPTION 'audit retention cannot be shorter than 730 days' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('nabd.allow_audit_purge', 'on', true);
  DELETE FROM audit_logs WHERE created_at < now() - p_older_than;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Remove the broad 0004 table grants from the API group, then restore only API needs.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM nabd_app;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM nabd_app;

-- Tenant-scoped application data. RLS remains the tenant boundary for both roles.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  tenants, users, sessions, whatsapp_connections, connection_attempts,
  contacts, contact_identities, conversations, messages, message_status_events,
  consent_events, rules, rule_versions, message_matches, action_executions,
  live_cards, notifications, ai_provider_configs, ai_results, outbound_messages,
  cost_ledger, message_templates, webhook_endpoints
TO nabd_app;

-- Worker does not need account-management or connection-attempt privileges.
GRANT SELECT ON TABLE tenants TO nabd_worker;
GRANT SELECT, DELETE ON TABLE sessions TO nabd_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  whatsapp_connections, contacts, contact_identities, conversations, messages,
  message_status_events, consent_events, rules, rule_versions, message_matches,
  action_executions, live_cards, notifications, ai_results, outbound_messages,
  cost_ledger, message_templates, webhook_endpoints
TO nabd_worker;

-- Audit evidence is append-only for both runtime roles.
GRANT SELECT, INSERT ON TABLE audit_logs TO nabd_app, nabd_worker;
REVOKE UPDATE, DELETE ON TABLE audit_logs FROM nabd_app, nabd_worker;
REVOKE UPDATE, DELETE ON TABLE consent_events, message_status_events FROM nabd_app, nabd_worker;

-- API: accept signed webhook payloads and publish outbox rows, but cannot mutate queues.
GRANT SELECT, INSERT ON TABLE webhook_events, outbox_events TO nabd_app;
GRANT SELECT ON TABLE worker_heartbeats TO nabd_app;

-- Worker-only system tables. The worker claims/updates jobs after routing via SECURITY DEFINER resolvers.
GRANT SELECT, UPDATE ON TABLE webhook_events, outbox_events TO nabd_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE worker_heartbeats TO nabd_worker;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO nabd_app, nabd_worker;

-- Do not silently reintroduce broad API grants for future tables. Future migrations must grant
-- the minimum required privileges explicitly. Worker defaults are intentionally not broad either.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM nabd_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM nabd_worker;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM nabd_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM nabd_worker;

-- API-only pre-tenant authentication resolvers.
REVOKE ALL ON FUNCTION auth_lookup_user(text), auth_lookup_session(bytea),
  auth_record_login(uuid, boolean, integer, integer) FROM PUBLIC, nabd_worker;
GRANT EXECUTE ON FUNCTION auth_lookup_user(text), auth_lookup_session(bytea),
  auth_record_login(uuid, boolean, integer, integer) TO nabd_app;

-- Both API and worker need the narrow webhook identity resolvers.
GRANT EXECUTE ON FUNCTION resolve_connection_by_phone_number_id(text),
  resolve_connection_by_waba_id(text) TO nabd_app, nabd_worker;

-- Cross-tenant queue/retention capabilities are worker-only.
REVOKE ALL ON FUNCTION list_tenants_for_retention(), claim_due_outbound(integer),
  fail_stuck_outbound(interval), claim_queued_actions(text, integer), purge_audit_logs(interval)
FROM PUBLIC, nabd_app;
GRANT EXECUTE ON FUNCTION list_tenants_for_retention(), claim_due_outbound(integer),
  fail_stuck_outbound(interval), claim_queued_actions(text, integer), purge_audit_logs(interval)
TO nabd_worker;
