SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.assets DROP CONSTRAINT assets_kind_check;
ALTER TABLE fundacao.assets ADD CONSTRAINT assets_kind_check CHECK (kind IN ('folder','dataset','pipeline','query','notebook','app','ontology','agent','action','file'));
CREATE TABLE fundacao.file_versions (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 asset_id fundacao.identifier NOT NULL, revision integer NOT NULL CHECK(revision>0),
 content text NOT NULL CHECK(octet_length(content)<=1048576), created_by fundacao.identifier NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,asset_id,revision),
 FOREIGN KEY(tenant_id,workspace_id,asset_id) REFERENCES fundacao.assets(tenant_id,workspace_id,asset_id)
);
ALTER TABLE fundacao.file_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.file_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.file_versions USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON fundacao.file_versions TO datacube_app;
ALTER TABLE fundacao.search_index DROP CONSTRAINT search_index_revalidate_check;
ALTER TABLE fundacao.search_index ADD CONSTRAINT search_index_revalidate_check
  CHECK (
    (resource_kind IN ('dataset','query','app','folder','notebook','pipeline','file') AND revalidate_check='catalog-resource') OR
    (resource_kind IN ('catalog','schema') AND revalidate_check='catalog-namespace') OR
    (resource_kind='table' AND revalidate_check='catalog-table') OR
    (resource_kind='action' AND revalidate_check='action-definition') OR
    (resource_kind IN ('alert','job','volume') AND revalidate_check=resource_kind) OR
    (resource_kind NOT IN ('dataset','query','app','folder','notebook','pipeline','file','catalog','schema','table','action','alert','job','volume') AND revalidate_check IS NULL)
  );

RESET ROLE;
