-- DAT-101 S1/S4/S8: Shared metadata; authorization continues in the object owner.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.object_metadata (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  resource_kind text NOT NULL,
  resource_id text NOT NULL,
  section text NOT NULL CHECK (section IN ('tags','access-request-destinations','classification','workspaces')),
  value jsonb NOT NULL CHECK (jsonb_typeof(value) = 'object'),
  revision integer NOT NULL CHECK (revision > 0),
  updated_by fundacao.identifier NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,workspace_id,resource_kind,resource_id,section)
);
ALTER TABLE fundacao.object_metadata ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.object_metadata FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.object_metadata TO datacube_app, fundacao_owner
  USING (tenant_id = nullif(current_setting('app.tenant_id',true),''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT, INSERT, UPDATE, DELETE ON fundacao.object_metadata TO datacube_app;
RESET ROLE;
