-- DAT-248 (CON-07/08 and U2M, slice 4): OAuth connection of a managed oauth-rest runtime connector. The app (client id and secret) is admin by connection;
-- the secret, the key that signs the state and the package of tokens (access + refresh) are encrypted in the vault with `managed.*` ids (service only);
-- the access token that runtime uses enters dados.custom_connections.secret_options as a common connection secret. Here only metadata and references:
-- no guard token column, secret or code. Workspace isolation guaranteed by database (same RESTRICTIVE policy of the other workspace-local
-- tables); static SQL without EXECUTE.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.managed_oauth_connections (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  connection_id fundacao.identifier NOT NULL,
  spec_id text NOT NULL CHECK (spec_id ~ '^[a-z0-9][a-z0-9-]{0,46}$'),
  state text NOT NULL CHECK (state IN ('configured','connected','expired','revoked')),
  client_id text NOT NULL CHECK (char_length(client_id) BETWEEN 1 AND 512),
  client_secret_ref jsonb NOT NULL CHECK (jsonb_typeof(client_secret_ref)='object' AND client_secret_ref ?& ARRAY['provider','id','revision']),
  state_key_ref jsonb NOT NULL CHECK (jsonb_typeof(state_key_ref)='object' AND state_key_ref ?& ARRAY['provider','id','revision']),
  token_ref jsonb CHECK (token_ref IS NULL OR (jsonb_typeof(token_ref)='object' AND token_ref ?& ARRAY['provider','id','revision'])),
  -- Repeal that the provider did not confirm: the token package is only left to repeat the revocation (access is over from here); it disappears when the provider confirms or the connection is redone.
  revoke_pending_ref jsonb CHECK (revoke_pending_ref IS NULL OR (jsonb_typeof(revoke_pending_ref)='object' AND revoke_pending_ref ?& ARRAY['provider','id','revision'])),
  access_expires_at timestamptz,
  scopes text[] NOT NULL DEFAULT '{}' CHECK (cardinality(scopes) <= 32),
  external_account text CHECK (external_account IS NULL OR char_length(external_account) <= 256),
  consented_by text CHECK (consented_by IS NULL OR char_length(consented_by) <= 256),
  connected_at timestamptz,
  refreshed_at timestamptz,
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 64),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,workspace_id,connection_id),
  FOREIGN KEY (tenant_id,workspace_id,connection_id) REFERENCES dados.custom_connections,
  CHECK ((state='connected') = (token_ref IS NOT NULL)),
  CHECK (revoke_pending_ref IS NULL OR state='revoked')
);
ALTER TABLE dados.managed_oauth_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.managed_oauth_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.managed_oauth_connections
  USING (tenant_id=nullif(current_setting('app.tenant_id',true),''))
  WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY workspace_isolation ON dados.managed_oauth_connections AS RESTRICTIVE FOR ALL USING (nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true)) WITH CHECK (nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true));

-- Start of the flow: the nonce of the state is once valid for the person and the connection that started it, until expires_at (10 min).
CREATE TABLE dados.managed_oauth_flows (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{32,64}$'),
  connection_id fundacao.identifier NOT NULL,
  subject_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  PRIMARY KEY (tenant_id,workspace_id,nonce),
  FOREIGN KEY (tenant_id,workspace_id,connection_id) REFERENCES dados.custom_connections
);
ALTER TABLE dados.managed_oauth_flows ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.managed_oauth_flows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.managed_oauth_flows
  USING (tenant_id=nullif(current_setting('app.tenant_id',true),''))
  WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY workspace_isolation ON dados.managed_oauth_flows AS RESTRICTIVE FOR ALL USING (nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true)) WITH CHECK (nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true));

GRANT SELECT,INSERT,UPDATE,DELETE ON dados.managed_oauth_connections TO datacube_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON dados.managed_oauth_flows TO datacube_app;
-- Consent and refresh only exchange the connection access token reference (never revision, destination or options).
GRANT UPDATE (secret_options) ON dados.custom_connections TO datacube_app;
RESET ROLE;
