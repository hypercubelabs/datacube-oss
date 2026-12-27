-- Catalog only guard the association and provenance; the document is Transformation.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.open_share_notebooks (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 share_id fundacao.identifier NOT NULL, alias text NOT NULL CHECK(alias ~ '^[a-z0-9][a-z0-9_-]{0,62}$'),
 snapshot_id fundacao.identifier NOT NULL, notebook_id fundacao.identifier NOT NULL,
 source_version text NOT NULL CHECK(source_version ~ '^v[1-9][0-9]{0,8}$'),
 source_digest text NOT NULL CHECK(source_digest ~ '^sha256:[a-f0-9]{64}$'),
 content_digest text NOT NULL CHECK(content_digest ~ '^sha256:[a-f0-9]{64}$'),
 publisher_id fundacao.identifier NOT NULL, publisher_kind text NOT NULL CHECK(publisher_kind IN('human','service')),
 publisher_purpose text NOT NULL CHECK(length(publisher_purpose) BETWEEN 1 AND 200),
 active boolean NOT NULL DEFAULT true, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,share_id,alias),
 UNIQUE(tenant_id,workspace_id,snapshot_id),
 FOREIGN KEY(tenant_id,workspace_id,share_id) REFERENCES dados.open_shares
);
ALTER TABLE dados.open_share_notebooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_share_notebooks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_share_notebooks
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE(active,revision) ON dados.open_share_notebooks TO datacube_app;
RESET ROLE;
