SET LOCAL ROLE aplicacoes_owner;
CREATE TABLE aplicacoes.object_view_layouts (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,type_id fundacao.identifier NOT NULL,revision integer NOT NULL CHECK(revision>0),
 PRIMARY KEY(tenant_id,workspace_id,type_id)
);
CREATE TABLE aplicacoes.object_view_layout_versions (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,type_id fundacao.identifier NOT NULL,revision integer NOT NULL CHECK(revision>0),
 layout jsonb NOT NULL,created_by fundacao.identifier NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,type_id,revision), FOREIGN KEY(tenant_id,workspace_id,type_id) REFERENCES aplicacoes.object_view_layouts(tenant_id,workspace_id,type_id)
);
ALTER TABLE aplicacoes.object_view_layouts ENABLE ROW LEVEL SECURITY; ALTER TABLE aplicacoes.object_view_layouts FORCE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.object_view_layout_versions ENABLE ROW LEVEL SECURITY; ALTER TABLE aplicacoes.object_view_layout_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes.object_view_layouts USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON aplicacoes.object_view_layout_versions USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON aplicacoes.object_view_layouts TO datacube_app;
GRANT SELECT,INSERT ON aplicacoes.object_view_layout_versions TO datacube_app;
RESET ROLE;
