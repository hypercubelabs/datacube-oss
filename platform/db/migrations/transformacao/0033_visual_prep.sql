-- DAT-199. Immutable document; active and revision belong to Catalog.
SET LOCAL ROLE transformacao_owner;
CREATE TABLE transformacao.visual_preparations (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 recipe_id fundacao.identifier NOT NULL, version_no integer NOT NULL CHECK(version_no>0),
 document jsonb NOT NULL CHECK(jsonb_typeof(document)='object' AND octet_length(document::text)<=65536),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,recipe_id,version_no)
);
ALTER TABLE transformacao.visual_preparations ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.visual_preparations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.visual_preparations
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON transformacao.visual_preparations TO datacube_app;
CREATE TABLE transformacao.visual_preparation_runs (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 recipe_id fundacao.identifier NOT NULL, version_no integer NOT NULL,
 run_id fundacao.identifier NOT NULL, dataset_id fundacao.identifier NOT NULL,
 destination text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,run_id),
 FOREIGN KEY(tenant_id,workspace_id,recipe_id,version_no) REFERENCES transformacao.visual_preparations
);
ALTER TABLE transformacao.visual_preparation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.visual_preparation_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.visual_preparation_runs
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON transformacao.visual_preparation_runs TO datacube_app;
RESET ROLE;
