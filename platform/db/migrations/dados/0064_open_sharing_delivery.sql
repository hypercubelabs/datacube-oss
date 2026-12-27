-- CAT-07: local provenance of concessions. These records do not replace Policy;
-- the reading decision shall revalidate the share, subjects and source at each request.
SET LOCAL ROLE fundacao_owner;
GRANT REFERENCES(tenant_id,workspace_id,asset_id) ON fundacao.assets TO dados_owner;
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.open_shares ADD COLUMN state text NOT NULL DEFAULT 'draft'
 CHECK(state IN ('draft','active','suspended','trashed'));

CREATE TABLE dados.open_share_assets (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 share_id fundacao.identifier NOT NULL, asset_id fundacao.identifier NOT NULL,
 source_workspace_id fundacao.identifier NOT NULL, catalog_id fundacao.identifier NOT NULL,
 catalog_name text NOT NULL, schema_name text NOT NULL, table_name text NOT NULL,
 dataset_id fundacao.identifier NOT NULL, allowed_columns text[] NOT NULL CHECK(cardinality(allowed_columns) BETWEEN 1 AND 10000),
 owner_subject_id fundacao.identifier NOT NULL, owner_kind text NOT NULL CHECK(owner_kind IN ('human','service')),
 publisher_purpose text NOT NULL CHECK(length(publisher_purpose) BETWEEN 1 AND 200),
 active boolean NOT NULL DEFAULT true, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,share_id,asset_id),
 UNIQUE(tenant_id,workspace_id,share_id,source_workspace_id,dataset_id),
 FOREIGN KEY(tenant_id,workspace_id,share_id) REFERENCES dados.open_shares(tenant_id,workspace_id,share_id),
 FOREIGN KEY(tenant_id,source_workspace_id,dataset_id) REFERENCES fundacao.assets(tenant_id,workspace_id,asset_id)
);
CREATE TABLE dados.open_share_assignments (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 share_id fundacao.identifier NOT NULL, recipient_id fundacao.identifier NOT NULL,
 active boolean NOT NULL DEFAULT true, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,share_id,recipient_id),
 FOREIGN KEY(tenant_id,workspace_id,share_id) REFERENCES dados.open_shares(tenant_id,workspace_id,share_id),
 FOREIGN KEY(tenant_id,workspace_id,recipient_id) REFERENCES dados.open_share_recipients(tenant_id,workspace_id,recipient_id)
);
CREATE TABLE dados.open_share_grants (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 share_id fundacao.identifier NOT NULL, recipient_id fundacao.identifier NOT NULL, asset_id fundacao.identifier NOT NULL,
 policy_workspace_id fundacao.identifier NOT NULL, policy_id fundacao.identifier NOT NULL,
 resource_kind text NOT NULL CHECK(resource_kind IN ('catalog','schema','dataset')),
 resource_id fundacao.identifier NOT NULL,
 active boolean NOT NULL DEFAULT true, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,policy_workspace_id,policy_id),
 FOREIGN KEY(tenant_id,workspace_id,share_id,asset_id) REFERENCES dados.open_share_assets(tenant_id,workspace_id,share_id,asset_id),
 FOREIGN KEY(tenant_id,workspace_id,share_id,recipient_id) REFERENCES dados.open_share_assignments(tenant_id,workspace_id,share_id,recipient_id)
);
CREATE INDEX open_share_grants_share ON dados.open_share_grants(tenant_id,workspace_id,share_id,recipient_id);
CREATE TABLE dados.open_share_catalog_bindings (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 share_id fundacao.identifier NOT NULL, recipient_id fundacao.identifier NOT NULL,
 catalog_id fundacao.identifier NOT NULL, consumer_workspace_id fundacao.identifier NOT NULL,
 active boolean NOT NULL DEFAULT true, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,share_id,recipient_id,catalog_id),
 FOREIGN KEY(tenant_id,workspace_id,share_id,recipient_id) REFERENCES dados.open_share_assignments(tenant_id,workspace_id,share_id,recipient_id)
);
CREATE INDEX open_share_bindings_consumer ON dados.open_share_catalog_bindings(tenant_id,consumer_workspace_id,catalog_id);

ALTER TABLE dados.open_share_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_share_assets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_share_assets
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.open_share_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_share_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_share_assignments
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.open_share_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_share_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_share_grants
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.open_share_catalog_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_share_catalog_bindings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_share_catalog_bindings
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON dados.open_share_assets,dados.open_share_assignments,dados.open_share_grants,dados.open_share_catalog_bindings TO datacube_app;
RESET ROLE;
