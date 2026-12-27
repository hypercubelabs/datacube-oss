SET LOCAL ROLE tess_owner;
CREATE TABLE tess.endpoints (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 endpoint_id fundacao.identifier NOT NULL,
 model_id fundacao.identifier NOT NULL,
 version_no integer NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
 enabled boolean NOT NULL,
 PRIMARY KEY (tenant_id,workspace_id,endpoint_id),
 UNIQUE (tenant_id,workspace_id,model_id,version_no),
 FOREIGN KEY (tenant_id,workspace_id,model_id,version_no)
  REFERENCES tess.registered_model_versions (tenant_id,workspace_id,model_id,version_no)
);
ALTER TABLE tess.endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.endpoints FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.endpoints
 USING (tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON tess.endpoints TO datacube_app;
GRANT UPDATE (enabled,revision) ON tess.endpoints TO datacube_app;
RESET ROLE;
