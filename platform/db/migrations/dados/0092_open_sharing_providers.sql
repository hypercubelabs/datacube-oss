-- DAT-248 (CON-06, consumer): external OpenSharing provider imported by profile file (Delta Sharing open).
-- The line guard the endpoint and the token REFERENCE in the vault (fundacao.secrets, prefix `sharing.`): the bearer token never enters here.
-- Metastore object (RLS by tenant): the catalog created on the provider can be linked to another workspace, such as foreign catalogs.
-- Static SQL, without EXECUTE or SELECT INTO.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.open_sharing_providers (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 provider_id fundacao.identifier NOT NULL,
 name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
 description text NOT NULL DEFAULT '' CHECK (length(description) <= 255),
 endpoint text NOT NULL CHECK (endpoint ~ '^https?://' AND length(endpoint) BETWEEN 8 AND 2048),
 endpoint_host text NOT NULL CHECK (length(endpoint_host) BETWEEN 1 AND 260),
 token_secret jsonb NOT NULL CHECK (jsonb_typeof(token_secret) = 'object' AND token_secret ? 'id' AND token_secret ? 'revision' AND token_secret ? 'provider'),
 token_expires_at timestamptz,
 owner_subject_id fundacao.identifier NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id, workspace_id, provider_id),
 UNIQUE (tenant_id, name)
);
ALTER TABLE dados.open_sharing_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_sharing_providers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_sharing_providers
 USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
 WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.open_sharing_providers TO datacube_app;
RESET ROLE;
