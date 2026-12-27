-- DAT-129: optional files in the installation storage, never in the image.
SET LOCAL ROLE aplicacoes_owner;
CREATE TABLE aplicacoes.map_regions (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  region_id fundacao.identifier NOT NULL,
  created_by fundacao.identifier NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  document jsonb NOT NULL,
  state text NOT NULL CHECK (state IN ('downloading','uploading','verifying','installed','failed','removed')),
  received_bytes bigint NOT NULL DEFAULT 0 CHECK (received_bytes >= 0),
  total_bytes bigint NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  error text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, region_id)
);
ALTER TABLE aplicacoes.map_regions ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.map_regions FORCE ROW LEVEL SECURITY;
CREATE POLICY map_region_read ON aplicacoes.map_regions FOR SELECT USING (
  tenant_id = nullif(current_setting('app.tenant_id',true),'')
  AND EXISTS (SELECT 1 FROM fundacao.memberships m WHERE m.tenant_id=map_regions.tenant_id
    AND m.workspace_id=map_regions.workspace_id AND m.subject_id=nullif(current_setting('app.subject',true),'') AND m.state='active')
);
CREATE POLICY map_region_create ON aplicacoes.map_regions FOR INSERT WITH CHECK (
  tenant_id = nullif(current_setting('app.tenant_id',true),'') AND created_by=nullif(current_setting('app.subject',true),'')
  AND EXISTS (SELECT 1 FROM fundacao.memberships m WHERE m.tenant_id=map_regions.tenant_id
    AND m.workspace_id=map_regions.workspace_id AND m.subject_id=nullif(current_setting('app.subject',true),'')
    AND m.state='active' AND m.subject_kind='human' AND 'admin'=ANY(m.groups))
);
CREATE POLICY map_region_write ON aplicacoes.map_regions FOR UPDATE USING (
  tenant_id = nullif(current_setting('app.tenant_id',true),'')
  AND EXISTS (SELECT 1 FROM fundacao.memberships m WHERE m.tenant_id=map_regions.tenant_id
    AND m.workspace_id=map_regions.workspace_id AND m.subject_id=nullif(current_setting('app.subject',true),'')
    AND m.state='active' AND m.subject_kind='human' AND 'admin'=ANY(m.groups))
) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT, INSERT ON aplicacoes.map_regions TO datacube_app;
GRANT UPDATE (revision,document,state,received_bytes,total_bytes,error,updated_at) ON aplicacoes.map_regions TO datacube_app;
RESET ROLE;
