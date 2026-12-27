-- DAT-248 (CON-16, slice 7): Partner Connect. One line by workspace partner connection: the dedicated service account (fundacao.memberships),
-- the token issued to it (aplicacoes.credentials, only the reference: the value is never recorded here or anywhere), the catalog and the schema
-- granted, privileges and published rules (fundacao.policies), the used warehouse and if it was Partner Connect that created it.
-- Disconnect keeps the line (state=disconnected) as history; only one active connection per partner and workspace.
-- Workspace isolation guaranteed by the database (same policy RESTRICTIVE of the other workspace-local tables); static SQL, without EXECUTE or SELECT INTO.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.partner_connections (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  connection_id fundacao.identifier NOT NULL,
  partner_id text NOT NULL CHECK (partner_id ~ '^partner-[a-z0-9-]{1,100}$'),
  service_principal_id fundacao.identifier NOT NULL,
  service_principal_name text NOT NULL CHECK (char_length(service_principal_name) BETWEEN 1 AND 256),
  credential_id uuid NOT NULL,
  token_expires_at timestamptz NOT NULL,
  catalog_name text NOT NULL CHECK (catalog_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  schema_name text NOT NULL CHECK (schema_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  compute_pool_id fundacao.identifier,
  compute_pool_created boolean NOT NULL DEFAULT false,
  privileges text[] NOT NULL CHECK (cardinality(privileges) BETWEEN 1 AND 4 AND privileges <@ ARRAY['USE CATALOG','USE SCHEMA','SELECT','CREATE TABLE']::text[]),
  policy_ids text[] NOT NULL DEFAULT '{}' CHECK (cardinality(policy_ids) <= 8),
  state text NOT NULL CHECK (state IN ('connected','disconnected')),
  created_by fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  disconnected_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (tenant_id, workspace_id, connection_id),
  CHECK ((state = 'disconnected') = (disconnected_at IS NOT NULL)),
  CHECK (compute_pool_created = false OR compute_pool_id IS NOT NULL)
);
CREATE UNIQUE INDEX partner_connections_active ON dados.partner_connections (tenant_id, workspace_id, partner_id) WHERE state = 'connected';
ALTER TABLE dados.partner_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.partner_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.partner_connections
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY workspace_isolation ON dados.partner_connections AS RESTRICTIVE FOR ALL USING (nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true)) WITH CHECK (nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.partner_connections TO datacube_app;

RESET ROLE;
