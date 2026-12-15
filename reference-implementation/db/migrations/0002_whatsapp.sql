-- NABD AI v2 · 0002 WhatsApp: connections, webhook store, outbox, identities (BSUID-aware), conversations, messages

CREATE TABLE whatsapp_connections (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  account_type         text NOT NULL CHECK (account_type IN ('WHATSAPP_BUSINESS_APP_COEXISTENCE', 'WHATSAPP_BUSINESS_PLATFORM', 'WHATSAPP_MESSENGER_PERSONAL')),
  status               text NOT NULL CHECK (status IN (
    'DRAFT','EMBEDDED_SIGNUP_STARTED','META_AUTHORIZED','COEXISTENCE_PENDING','QR_DISPLAYED_BY_META','QR_CONFIRMED','PHONE_NUMBER_REGISTERED',
    'WEBHOOK_SUBSCRIBED','VERIFYING','ACTIVE','DEGRADED','REAUTH_REQUIRED','OFFBOARDED','RECONNECT_PENDING','DISCONNECTED','CANCELLED','EXPIRED',
    'NOT_ELIGIBLE','OFFICIAL_QR_NOT_AVAILABLE','UNSUPPORTED_OFFICIAL_INTEGRATION','FAILED')),
  strict_qr            boolean NOT NULL DEFAULT true,
  qr_gate              text NOT NULL DEFAULT 'NOT_APPLICABLE' CHECK (qr_gate IN ('PASSED', 'FAILED', 'NOT_APPLICABLE')),
  display_name         text,
  waba_id              text,
  phone_number_id      text,
  display_phone_number text,
  business_id          text,
  quality_rating       text,
  access_token_enc     jsonb,                                  -- Envelope (AES-256-GCM, per-secret DEK). NEVER plaintext.
  token_expires_at     timestamptz,
  webhook_subscribed   boolean NOT NULL DEFAULT false,
  webhook_verified_at  timestamptz,
  api_check_ok_at      timestamptz,
  first_event_at       timestamptz,
  last_event_at        timestamptz,
  history_sync_state   text NOT NULL DEFAULT 'NONE' CHECK (history_sync_state IN ('NONE', 'REQUESTED', 'IN_PROGRESS', 'COMPLETE', 'DECLINED')),
  history_sync_progress smallint,
  last_error_code      text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  -- Personal WhatsApp Messenger is modelled but can NEVER hold credentials or become connected.
  CONSTRAINT messenger_never_connectable CHECK (account_type <> 'WHATSAPP_MESSENGER_PERSONAL'
    OR (status = 'UNSUPPORTED_OFFICIAL_INTEGRATION' AND access_token_enc IS NULL AND waba_id IS NULL))
);
-- One live connection per phone number across ALL tenants: webhook routing can never be ambiguous or hijacked.
CREATE UNIQUE INDEX whatsapp_connections_phone_uq ON whatsapp_connections (phone_number_id)
  WHERE phone_number_id IS NOT NULL AND status NOT IN ('DISCONNECTED', 'CANCELLED', 'EXPIRED', 'FAILED');
CREATE INDEX whatsapp_connections_waba_idx ON whatsapp_connections (waba_id);
CREATE INDEX whatsapp_connections_tenant_idx ON whatsapp_connections (tenant_id, status);

CREATE TABLE connection_attempts (          -- Embedded Signup attempts: single-use, user-bound, short-lived (CSRF/replay defense)
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES whatsapp_connections(id) ON DELETE CASCADE,
  es_version    text NOT NULL DEFAULT 'v5',
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- System tables (no tenant: the gateway cannot know the tenant before parsing). Raw bodies are purged by the retention job.
CREATE TABLE webhook_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payload_sha256 text NOT NULL UNIQUE,                         -- replay/duplicate guard at the byte level
  raw_body       text,                                         -- authentic Meta payload; NULL after retention purge
  raw_purged_at  timestamptz,
  waba_ids       text[] NOT NULL DEFAULT '{}',
  phone_number_ids text[] NOT NULL DEFAULT '{}',
  status         text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED', 'PROCESSING', 'COMPLETED', 'RETRYING', 'FAILED')),
  attempts       integer NOT NULL DEFAULT 0,
  last_error     text,
  summary        jsonb,
  correlation_id text,
  received_at    timestamptz NOT NULL DEFAULT now(),
  processed_at   timestamptz
);
CREATE INDEX webhook_events_open_idx ON webhook_events (received_at) WHERE status IN ('RECEIVED', 'PROCESSING', 'RETRYING', 'FAILED');

CREATE TABLE outbox_events (                -- transactional outbox: Postgres is the truth, Redis is only the delivery channel
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic         text NOT NULL,
  aggregate_id  uuid NOT NULL,
  payload       jsonb NOT NULL,
  status        text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DISPATCHED')),
  attempts      integer NOT NULL DEFAULT 0,
  available_at  timestamptz NOT NULL DEFAULT now(),
  leased_until  timestamptz,
  last_error    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz
);
CREATE INDEX outbox_due_idx ON outbox_events (available_at) WHERE status = 'PENDING';

CREATE TABLE contacts (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  display_name             text,
  username                 text,                               -- WhatsApp username (mutable, never an identity key)
  is_blocked               boolean NOT NULL DEFAULT false,     -- applied BEFORE cards/alerts/automations
  marketing_opt_in         text NOT NULL DEFAULT 'UNKNOWN' CHECK (marketing_opt_in IN ('OPTED_IN', 'OPTED_OUT', 'UNKNOWN')),
  marketing_opt_changed_at timestamptz,
  tags                     text[] NOT NULL DEFAULT '{}',
  first_seen_at            timestamptz NOT NULL DEFAULT now(),
  last_seen_at             timestamptz NOT NULL DEFAULT now(),
  created_at               timestamptz NOT NULL DEFAULT now()
);

-- A contact is found through ANY identity: phone numbers may be absent (usernames) and BSUIDs can rotate (old ones stay as aliases).
-- STRICT privacy mode: store HMAC-SHA256(value, pepper) in `value` (blind index) and the real value in `value_enc` (envelope).
CREATE TABLE contact_identities (
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('PHONE', 'BSUID', 'PARENT_BSUID')),
  value         text NOT NULL,
  value_enc     jsonb,
  contact_id    uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  is_current    boolean NOT NULL DEFAULT true,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, kind, value)
);
CREATE INDEX contact_identities_contact_idx ON contact_identities (contact_id);

CREATE TABLE conversations (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  connection_id            uuid NOT NULL REFERENCES whatsapp_connections(id) ON DELETE CASCADE,
  contact_id               uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  status                   text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PENDING', 'RESOLVED', 'ARCHIVED')),
  assigned_user_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  last_message_at          timestamptz,
  last_customer_inbound_at timestamptz,                        -- anchor of the 24h customer-service window (customer messages ONLY)
  unread_count             integer NOT NULL DEFAULT 0,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, contact_id)
);
CREATE INDEX conversations_tenant_recent_idx ON conversations (tenant_id, last_message_at DESC);

CREATE TABLE messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  connection_id       uuid NOT NULL REFERENCES whatsapp_connections(id) ON DELETE CASCADE,
  conversation_id     uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  contact_id          uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  provider_message_id text NOT NULL,
  direction           text NOT NULL CHECK (direction IN ('INBOUND', 'OUTBOUND')),
  origin              text NOT NULL CHECK (origin IN ('CUSTOMER', 'BUSINESS_APP_ECHO', 'API', 'HISTORY_SYNC')),
  message_type        text NOT NULL,
  text_content        text,
  text_normalized     text,                                    -- output of normalizeText(): feeds trigram search
  provider_timestamp  timestamptz,
  received_at         timestamptz NOT NULL DEFAULT now(),
  is_historical       boolean NOT NULL DEFAULT false,          -- history sync = record only (no alerts, no unread)
  delivery_status     text CHECK (delivery_status IN ('sent', 'delivered', 'read', 'failed')),
  delivery_status_at  timestamptz,
  via_ad              boolean NOT NULL DEFAULT false,
  context_message_id  text,
  media               jsonb,
  pricing             jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT messages_provider_uq UNIQUE (connection_id, provider_message_id)
);
CREATE INDEX messages_conversation_idx ON messages (conversation_id, provider_timestamp DESC);
CREATE INDEX messages_tenant_received_idx ON messages (tenant_id, received_at DESC);
CREATE INDEX messages_text_trgm_idx ON messages USING gin (text_normalized gin_trgm_ops) WHERE text_normalized IS NOT NULL;

CREATE FUNCTION delivery_rank(s text) RETURNS integer LANGUAGE sql IMMUTABLE AS
  $$ SELECT CASE s WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 0 END $$;

CREATE TABLE message_status_events (       -- append-only delivery history (also feeds the cost ledger)
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  connection_id       uuid NOT NULL REFERENCES whatsapp_connections(id) ON DELETE CASCADE,
  provider_message_id text NOT NULL,
  status              text NOT NULL,
  provider_timestamp  timestamptz,
  pricing             jsonb,
  error_code          integer,
  received_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, provider_message_id, status)
);

CREATE TABLE consent_events (              -- proof of opt-in/opt-out (user_preferences webhook, business records, imports)
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  contact_id  uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  category    text NOT NULL,
  value       text NOT NULL CHECK (value IN ('OPTED_IN', 'OPTED_OUT')),
  source      text NOT NULL CHECK (source IN ('USER_PREFERENCE_WEBHOOK', 'BUSINESS_RECORD', 'IMPORT', 'ADMIN')),
  evidence    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
