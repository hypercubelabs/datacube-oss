-- DAT-248 (CAT-07): model registered within a OpenSharing Share. Each line is a chosen version, trapped by immutable reference to the artifact
-- (id, version and digest); the recipient lists the versions and downloads the portable artifact through the ML owner port, nothing executes here.
-- Catalog guard only the association and provenance; the record continues in tess.registered_models. Object of the metastore: RLS by tenant.
-- Static SQL, without EXECUTE or SELECT INTO.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.open_share_models (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 share_id fundacao.identifier NOT NULL, alias text NOT NULL CHECK(alias ~ '^[a-z0-9][a-z0-9_-]{0,62}$'),
 version_no integer NOT NULL CHECK(version_no>0),
 model_id fundacao.identifier NOT NULL,
 catalog_name text NOT NULL CHECK(catalog_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
 schema_name text NOT NULL CHECK(schema_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
 model_name text NOT NULL CHECK(length(model_name) BETWEEN 1 AND 128),
 artifact_id fundacao.identifier NOT NULL, artifact_version text NOT NULL CHECK(length(artifact_version) BETWEEN 1 AND 64),
 artifact_digest text NOT NULL CHECK(artifact_digest ~ '^sha256:[a-f0-9]{64}$'),
 publisher_id fundacao.identifier NOT NULL, publisher_kind text NOT NULL CHECK(publisher_kind IN('human','service')),
 publisher_purpose text NOT NULL CHECK(length(publisher_purpose) BETWEEN 1 AND 200),
 active boolean NOT NULL DEFAULT true, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,share_id,alias,version_no),
 FOREIGN KEY(tenant_id,workspace_id,share_id) REFERENCES dados.open_shares
);
ALTER TABLE dados.open_share_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_share_models FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_share_models
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE(active,revision) ON dados.open_share_models TO datacube_app;
RESET ROLE;
