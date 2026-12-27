-- DAT-207 T4.5b provides read-only connectors for Gmail, Calendar and Drive through one Google login, and for GitHub.
-- Each connection belongs to one person. FORCE RLS isolates tenants and the service filters by user. Only the vault stores
-- tokens and OAuth client secrets. Administrators enable each connector per workspace and register its OAuth app.
SET LOCAL ROLE tess_owner;

-- admin key by connector. `mode` only accepts read at this stage; writing enters later as proposed with Approve.
CREATE TABLE tess.work_connector_settings (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  provider      text NOT NULL CHECK (provider IN ('google','github')),
  enabled       boolean NOT NULL DEFAULT false,
  mode          text NOT NULL DEFAULT 'read' CHECK (mode IN ('read')),
  -- Installation OAuth App: Client id is no secret; the secret and key that signs the state stay in the vault.
  client_id     text CHECK (client_id IS NULL OR char_length(client_id) BETWEEN 1 AND 512),
  client_secret_ref jsonb CHECK (client_secret_ref IS NULL OR (jsonb_typeof(client_secret_ref) = 'object' AND client_secret_ref ?& ARRAY['provider','id','revision'])),
  state_key_ref jsonb CHECK (state_key_ref IS NULL OR (jsonb_typeof(state_key_ref) = 'object' AND state_key_ref ?& ARRAY['provider','id','revision'])),
  redirect_uri  text CHECK (redirect_uri IS NULL OR char_length(redirect_uri) BETWEEN 8 AND 2048),
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by    text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, provider),
  CHECK (NOT enabled OR (client_id IS NOT NULL AND client_secret_ref IS NOT NULL AND state_key_ref IS NOT NULL AND redirect_uri IS NOT NULL))
);

-- Connection of the person with the provider. `secret_ref` points the package of tokens in the vault; `access_expires_at` guides the refresh.
CREATE TABLE tess.work_connections (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  subject_id    text NOT NULL,
  provider      text NOT NULL CHECK (provider IN ('google','github')),
  state         text NOT NULL CHECK (state IN ('connected','expired','revoked')),
  scopes        text[] NOT NULL DEFAULT '{}' CHECK (cardinality(scopes) <= 32),
  secret_ref    jsonb CHECK (secret_ref IS NULL OR (jsonb_typeof(secret_ref) = 'object' AND secret_ref ?& ARRAY['provider','id','revision'])),
  access_expires_at timestamptz,
  external_account text CHECK (external_account IS NULL OR char_length(external_account) <= 256),
  last_error    text CHECK (last_error IS NULL OR char_length(last_error) <= 64),
  connected_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  refreshed_at  timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, subject_id, provider),
  CHECK ((state = 'connected') = (secret_ref IS NOT NULL) OR state = 'expired')
);

-- Start of the OAuth flow: the nonce of the state is valid once, for the person who started it, until `expires_at` (10 min).
CREATE TABLE tess.work_connection_flows (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  nonce         text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{32,64}$'),
  subject_id    text NOT NULL,
  provider      text NOT NULL CHECK (provider IN ('google','github')),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, nonce)
);

-- Livro-razo of connections (only attached): connected, renewed, expired, revoked on provider, disconnected. Never guard token nor content.
CREATE TABLE tess.work_connection_events (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  event_id      uuid NOT NULL DEFAULT gen_random_uuid(),
  subject_id    text NOT NULL,
  provider      text NOT NULL CHECK (provider IN ('google','github')),
  event         text NOT NULL CHECK (event IN ('connected','refreshed','expired','remote_revoked','remote_revoke_failed','disconnected','settings_changed')),
  detail        text CHECK (detail IS NULL OR char_length(detail) <= 64),
  at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, event_id)
);
CREATE INDEX work_connection_events_by_subject ON tess.work_connection_events (tenant_id, workspace_id, subject_id, at DESC);

-- Readings made by connectors: receipt and limited result (given without authority), reread only by those who asked to be citable source.
CREATE TABLE tess.work_connector_reads (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  read_id       fundacao.identifier NOT NULL,
  provider      text NOT NULL CHECK (provider IN ('google','github')),
  capability_id text NOT NULL,
  adapter_digest text NOT NULL,
  subject_id    text NOT NULL,
  invocation_id text,
  idempotency_key text NOT NULL,
  state         text NOT NULL CHECK (state IN ('executing','succeeded','failed')),
  input         jsonb NOT NULL CHECK (jsonb_typeof(input) = 'object' AND pg_column_size(input) < 65536),
  classification text NOT NULL DEFAULT 'internal' CHECK (classification IN ('public','internal','restricted')),
  result        jsonb CHECK (result IS NULL OR pg_column_size(result) < 131072),
  receipt       jsonb CHECK (receipt IS NULL OR jsonb_typeof(receipt) = 'object'),
  failure_code  text CHECK (failure_code IS NULL OR char_length(failure_code) <= 64),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at   timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, read_id),
  UNIQUE (tenant_id, workspace_id, subject_id, idempotency_key)
);
CREATE INDEX work_connector_reads_by_subject ON tess.work_connector_reads (tenant_id, workspace_id, subject_id, created_at DESC);

ALTER TABLE tess.work_connector_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.work_connector_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.work_connector_settings
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON tess.work_connector_settings TO datacube_app;
ALTER TABLE tess.work_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.work_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.work_connections
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON tess.work_connections TO datacube_app;
ALTER TABLE tess.work_connection_flows ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.work_connection_flows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.work_connection_flows
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON tess.work_connection_flows TO datacube_app;
ALTER TABLE tess.work_connection_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.work_connection_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.work_connection_events
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON tess.work_connection_events TO datacube_app;
ALTER TABLE tess.work_connector_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.work_connector_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.work_connector_reads
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON tess.work_connector_reads TO datacube_app;
RESET ROLE;
