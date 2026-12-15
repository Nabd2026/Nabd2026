-- NABD AI · 0006 direct linked-device QR (experimental, unofficial transport)
-- QR is transient in API memory; only encrypted long-lived auth state is persisted.

ALTER TABLE whatsapp_connections
  DROP CONSTRAINT whatsapp_connections_account_type_check,
  DROP CONSTRAINT whatsapp_connections_status_check,
  DROP CONSTRAINT messenger_never_connectable;

ALTER TABLE whatsapp_connections
  ADD CONSTRAINT whatsapp_connections_account_type_check CHECK (account_type IN (
    'WHATSAPP_BUSINESS_APP_COEXISTENCE', 'WHATSAPP_BUSINESS_PLATFORM',
    'WHATSAPP_MESSENGER_PERSONAL', 'WHATSAPP_LINKED_DEVICE'
  )),
  ADD CONSTRAINT whatsapp_connections_status_check CHECK (status IN (
    'DRAFT','EMBEDDED_SIGNUP_STARTED','META_AUTHORIZED','COEXISTENCE_PENDING','QR_DISPLAYED_BY_META','QR_CONFIRMED',
    'PHONE_NUMBER_REGISTERED','WEBHOOK_SUBSCRIBED','VERIFYING','ACTIVE','DEGRADED','REAUTH_REQUIRED',
    'OFFBOARDED','RECONNECT_PENDING','DISCONNECTED','CANCELLED','EXPIRED','NOT_ELIGIBLE',
    'OFFICIAL_QR_NOT_AVAILABLE','UNSUPPORTED_OFFICIAL_INTEGRATION','FAILED',
    'LINKED_DEVICE_CONNECTING','LINKED_DEVICE_QR_PENDING','LINKED_DEVICE_CONNECTED'
  ));

ALTER TABLE whatsapp_connections
  ADD COLUMN linked_device_auth_enc jsonb,
  ADD COLUMN linked_device_jid text,
  ADD COLUMN linked_device_connected_at timestamptz,
  ADD CONSTRAINT linked_device_auth_isolated CHECK (
    account_type = 'WHATSAPP_LINKED_DEVICE'
    OR (linked_device_auth_enc IS NULL AND linked_device_jid IS NULL AND linked_device_connected_at IS NULL)
  );

-- A linked-device identity can be paired to only one live connection across all tenants.
CREATE UNIQUE INDEX whatsapp_connections_linked_jid_uq
  ON whatsapp_connections (linked_device_jid)
  WHERE linked_device_jid IS NOT NULL AND status NOT IN ('DISCONNECTED','CANCELLED','EXPIRED','FAILED');
