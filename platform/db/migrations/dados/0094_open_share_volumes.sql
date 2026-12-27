-- DAT-248 (CAT-07): volume within a OpenSharing Share. Catalog guard only the association and provenance (who published, for
-- what purpose); files continue in the publisher volume (dados.volume_entries and storage) and are read live by the owner port
-- Volumes, only as long as the share, the assignment, membership and normal reading of the publisher continue to be valid. Object of the metastore: RLS by tenant.
-- Static SQL, without EXECUTE or SELECT INTO.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.open_share_volumes (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 share_id fundacao.identifier NOT NULL, alias text NOT NULL CHECK(alias ~ '^[a-z0-9][a-z0-9_-]{0,62}$'),
 volume_id fundacao.identifier NOT NULL,
 catalog_name text NOT NULL CHECK(catalog_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
 schema_name text NOT NULL CHECK(schema_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
 volume_name text NOT NULL CHECK(volume_name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
 volume_type text NOT NULL CHECK(volume_type IN('MANAGED','EXTERNAL')),
 publisher_id fundacao.identifier NOT NULL, publisher_kind text NOT NULL CHECK(publisher_kind IN('human','service')),
 publisher_purpose text NOT NULL CHECK(length(publisher_purpose) BETWEEN 1 AND 200),
 active boolean NOT NULL DEFAULT true, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,share_id,alias),
 FOREIGN KEY(tenant_id,workspace_id,share_id) REFERENCES dados.open_shares,
 FOREIGN KEY(tenant_id,workspace_id,volume_id) REFERENCES dados.volumes(tenant_id,workspace_id,volume_id)
);
ALTER TABLE dados.open_share_volumes ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_share_volumes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_share_volumes
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE(active,revision) ON dados.open_share_volumes TO datacube_app;
RESET ROLE;
