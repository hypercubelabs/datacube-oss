-- Workspace secrets, distinct from catalog.schema.secret objects.
-- The values remain in the fundacao.secrets safe with private supply.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.secret_scopes (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 scope_id uuid NOT NULL,
 name text NOT NULL CHECK(name ~ '^[A-Za-z0-9_@.-]{1,128}$'),
 created_by fundacao.identifier NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 deleted_at timestamptz,
 PRIMARY KEY(tenant_id,workspace_id,scope_id)
);
CREATE UNIQUE INDEX secret_scope_name ON dados.secret_scopes(tenant_id,workspace_id,lower(name)) WHERE deleted_at IS NULL;
CREATE TABLE dados.secret_scope_keys (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 scope_id uuid NOT NULL,
 key_id uuid NOT NULL,
 name text NOT NULL CHECK(name ~ '^[A-Za-z0-9_.-]{1,128}$' AND name NOT IN('.','..')),
 secret_ref jsonb NOT NULL CHECK((secret_ref=jsonb_build_object('provider','workspace-secret','id',key_id::text,'revision',secret_ref->>'revision') AND secret_ref->>'revision' ~ '^[1-9][0-9]{0,9}$') IS TRUE),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 deleted_at timestamptz,
 PRIMARY KEY(tenant_id,workspace_id,key_id),
 FOREIGN KEY(tenant_id,workspace_id,scope_id) REFERENCES dados.secret_scopes(tenant_id,workspace_id,scope_id)
);
CREATE UNIQUE INDEX secret_scope_key_name ON dados.secret_scope_keys(tenant_id,workspace_id,scope_id,lower(name)) WHERE deleted_at IS NULL;
ALTER TABLE dados.secret_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.secret_scopes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.secret_scopes
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.secret_scope_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.secret_scope_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.secret_scope_keys
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON dados.secret_scopes,dados.secret_scope_keys TO datacube_app;
GRANT UPDATE(revision,updated_at,deleted_at) ON dados.secret_scopes TO datacube_app;
GRANT UPDATE(secret_ref,revision,updated_at,deleted_at) ON dados.secret_scope_keys TO datacube_app;
RESET ROLE;
