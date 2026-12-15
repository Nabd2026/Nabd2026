-- NABD AI v2 · 0003 intelligence: rules, matches, actions, cards, AI, outbound, cost, ops

CREATE TABLE rules (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('KEYWORD', 'RADAR')),
  name               text NOT NULL,
  description        text,
  status             text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'TESTING', 'ACTIVE', 'PAUSED', 'ARCHIVED', 'ERROR')),
  source             text NOT NULL DEFAULT 'HUMAN' CHECK (source IN ('HUMAN', 'AI')),   -- who AUTHORED the draft; AI never self-activates
  connection_ids     uuid[],                                                            -- NULL = every connection of the tenant
  current_version_id uuid,
  created_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rule_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rule_id       uuid NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
  version       integer NOT NULL,
  keyword_rule  jsonb NOT NULL,                  -- KeywordRule (engine/keyword.ts)
  definition    jsonb NOT NULL,                  -- RuleDefinition (engine/rules.ts), validated by validateRuleDefinition()
  version_hash  text NOT NULL,                   -- sha256(stableStringify({keyword_rule, definition})): approvals bind to THIS hash
  test_report   jsonb,
  approver_kind text CHECK (approver_kind IN ('HUMAN', 'AI', 'SYSTEM')),
  approved_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_at   timestamptz,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, version),
  CONSTRAINT approval_is_human CHECK (approved_at IS NULL OR (approver_kind = 'HUMAN' AND approved_by IS NOT NULL))
);
ALTER TABLE rules ADD CONSTRAINT rules_current_version_fk FOREIGN KEY (current_version_id) REFERENCES rule_versions(id) DEFERRABLE INITIALLY DEFERRED;

-- Defense in depth for "AI cannot activate": the DATABASE refuses ACTIVE unless the current version has a human approval.
CREATE FUNCTION rules_require_human_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'ACTIVE' AND NOT EXISTS (
    SELECT 1 FROM rule_versions v WHERE v.id = NEW.current_version_id AND v.approver_kind = 'HUMAN' AND v.approved_by IS NOT NULL AND v.approved_at IS NOT NULL
  ) THEN RAISE EXCEPTION 'rule % cannot be ACTIVE without a human-approved version', NEW.id; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rules_active_guard BEFORE INSERT OR UPDATE ON rules FOR EACH ROW EXECUTE FUNCTION rules_require_human_approval();

CREATE TABLE message_matches (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rule_id       uuid NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
  message_id    uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  match_score   smallint NOT NULL CHECK (match_score BETWEEN 0 AND 100),
  match_type    text,
  explanation   text[] NOT NULL DEFAULT '{}',
  actions_completed boolean NOT NULL DEFAULT false,         -- retry-safe: false until every action has been applied
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, message_id)
);

CREATE TABLE action_executions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  idempotency_key  text NOT NULL UNIQUE,                    -- `${matchId}:${index}:${type}`
  match_id         uuid NOT NULL REFERENCES message_matches(id) ON DELETE CASCADE,
  type             text NOT NULL CHECK (type IN ('CREATE_LIVE_CARD','SAVE_RESULT','ADD_TAG','ASSIGN_CONVERSATION','CREATE_ALERT','SEND_EMAIL','CREATE_DRAFT_REPLY','NOTIFY_WEBHOOK','SEND_WHATSAPP_MESSAGE')),
  mode             text NOT NULL CHECK (mode IN ('EXECUTE', 'REQUEST_APPROVAL')),
  status           text NOT NULL DEFAULT 'DONE' CHECK (status IN ('DONE', 'QUEUED', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'FAILED')),
  params           jsonb NOT NULL DEFAULT '{}'::jsonb,
  approved_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_content_sha256 text,                              -- approval is bound to the exact content that will be sent
  attempts         integer NOT NULL DEFAULT 0,               -- external deliveries (NOTIFY_WEBHOOK): retry bookkeeping
  next_attempt_at  timestamptz,
  leased_until     timestamptz,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE live_cards (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq             bigint GENERATED ALWAYS AS IDENTITY,                       -- monotonic cursor for SSE / Last-Event-ID resume
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id      uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  match_id        uuid NOT NULL UNIQUE REFERENCES message_matches(id) ON DELETE CASCADE,   -- one card per match, even across retries
  priority        text NOT NULL CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  intent          text,
  status          text NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW', 'SEEN', 'HANDLED', 'DISMISSED')),
  handled_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  handled_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX live_cards_feed_idx ON live_cards (tenant_id, seq DESC);

CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id    uuid REFERENCES users(id) ON DELETE CASCADE,
  match_id   uuid NOT NULL REFERENCES message_matches(id) ON DELETE CASCADE,
  channel    text NOT NULL CHECK (channel IN ('IN_APP', 'EMAIL', 'WEBHOOK')),
  priority   text NOT NULL CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  status     text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'FAILED', 'READ')),
  attempts   integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  read_at    timestamptz,
  UNIQUE NULLS NOT DISTINCT (match_id, channel, user_id)
);

CREATE TABLE ai_provider_configs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider    text NOT NULL CHECK (provider IN ('anthropic', 'openai-compatible', 'gemini', 'local')),
  model       text NOT NULL,
  base_url    text,                                          -- validated by assertSafeOutboundUrl() (SSRF) before save AND before every call
  api_key_enc jsonb,                                         -- Envelope
  role        text NOT NULL DEFAULT 'PRIMARY' CHECK (role IN ('PRIMARY', 'FALLBACK')),
  timeout_ms  integer NOT NULL DEFAULT 15000 CHECK (timeout_ms BETWEEN 1000 AND 60000),
  enabled     boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ai_provider_one_role_idx ON ai_provider_configs (tenant_id, role) WHERE enabled;

CREATE TABLE ai_results (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  message_id        uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  rule_id           uuid REFERENCES rules(id) ON DELETE SET NULL,
  provider          text NOT NULL,
  model             text NOT NULL,
  prompt_version    text NOT NULL,
  analysis          jsonb NOT NULL,                          -- validated AIMessageAnalysis
  injection_signals text[] NOT NULL DEFAULT '{}',
  redaction_counts  jsonb NOT NULL DEFAULT '{}'::jsonb,      -- what was masked before leaving (counts only, never values)
  input_tokens      integer,
  output_tokens     integer,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_results_message_idx ON ai_results (message_id);

CREATE TABLE outbound_messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  connection_id       uuid NOT NULL REFERENCES whatsapp_connections(id) ON DELETE CASCADE,
  conversation_id     uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  contact_id          uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  idempotency_key     text NOT NULL UNIQUE,
  kind                text NOT NULL CHECK (kind IN ('FREE_FORM', 'TEMPLATE')),
  template_name       text,
  template_category   text CHECK (template_category IN ('MARKETING', 'UTILITY', 'AUTHENTICATION')),
  origin              text NOT NULL CHECK (origin IN ('HUMAN', 'AUTOMATION', 'AI')),
  content             jsonb NOT NULL,                      -- OutboundContent (text or template + params): what the approver SAW
  template_approved   boolean NOT NULL DEFAULT false,      -- set from the template registry (Phase 11 syncs it from Meta)
  body_sha256         text NOT NULL,                       -- sha256(stableStringify(content)); approvals bind to it
  status              text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'QUEUED', 'SENT', 'FAILED', 'CANCELLED')),
  attempts            integer NOT NULL DEFAULT 0,
  next_attempt_at     timestamptz,                         -- QUEUED + NULL = "in flight" (never auto-retried: ambiguous sends need a human)
  leased_until        timestamptz,                         -- multi-worker claim lease (claim_due_outbound)
  updated_at          timestamptz NOT NULL DEFAULT now(),
  approved_by         uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_content_sha256 text,
  estimated_cost_minor integer,
  provider_message_id text,
  last_error_code     text,
  created_by          uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  sent_at             timestamptz
);

CREATE INDEX outbound_due_idx ON outbound_messages (created_at) WHERE status IN ('APPROVED', 'QUEUED');

CREATE TABLE cost_ledger (                  -- per-message billing evidence from status webhooks (`pricing`) + budget guard inputs
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  connection_id       uuid NOT NULL REFERENCES whatsapp_connections(id) ON DELETE CASCADE,
  provider_message_id text NOT NULL,
  category            text,
  billable            boolean,
  estimate_minor      integer,
  currency            text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, provider_message_id)
);

CREATE TABLE message_templates (            -- registry synced from Meta: ONLY status APPROVED is sendable
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  connection_id    uuid NOT NULL REFERENCES whatsapp_connections(id) ON DELETE CASCADE,
  name             text NOT NULL,
  language         text NOT NULL,
  status           text NOT NULL,
  category         text CHECK (category IN ('MARKETING', 'UTILITY', 'AUTHENTICATION')),
  meta_id          text,
  body_param_count integer NOT NULL DEFAULT 0,       -- highest {{n}} of the BODY: a send must provide exactly this many params
  removed_at       timestamptz,                      -- vanished from Meta at the last sync ⇒ no longer sendable
  synced_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, name, language)
);

CREATE TABLE webhook_endpoints (            -- customer-configured outbound notification URLs
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  url          text NOT NULL,
  secret_enc   jsonb NOT NULL,
  validated_at timestamptz,                  -- set only after assertSafeOutboundUrl() passes (re-validated on every delivery)
  enabled      boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE worker_heartbeats (
  worker_id text PRIMARY KEY,
  role      text NOT NULL,
  beat_at   timestamptz NOT NULL DEFAULT now(),
  info      jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE backup_records (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('LOGICAL_DUMP', 'RESTORE_TEST')),
  status     text NOT NULL CHECK (status IN ('STARTED', 'OK', 'FAILED')),
  size_bytes bigint,
  checksum   text,
  note       text,
  created_at timestamptz NOT NULL DEFAULT now()
);
