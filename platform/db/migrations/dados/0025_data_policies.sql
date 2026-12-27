SET LOCAL ROLE dados_owner;
CREATE TABLE dados.governed_tags (
  tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,
  tag_key text NOT NULL CHECK(char_length(tag_key) BETWEEN 1 AND 256),
  definition jsonb NOT NULL CHECK(jsonb_typeof(definition)='object'),
  owner_subject_id fundacao.identifier NOT NULL,owner_kind text NOT NULL CHECK(owner_kind IN('human','service')),
  revision integer NOT NULL CHECK(revision>0),deleted_at timestamptz,
  PRIMARY KEY(tenant_id,workspace_id,tag_key)
);
CREATE TABLE dados.data_policies (
  tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,
  policy_id fundacao.identifier NOT NULL,securable_kind text NOT NULL CHECK(securable_kind IN('metastore','catalog','schema','dataset')),
  securable_id text NOT NULL,name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 256),
  definition jsonb NOT NULL CHECK(jsonb_typeof(definition)='object'),
  executable jsonb NOT NULL CHECK(jsonb_typeof(executable)='object'),
  created_by fundacao.identifier NOT NULL,revision integer NOT NULL CHECK(revision>0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),deleted_at timestamptz,
  PRIMARY KEY(tenant_id,workspace_id,policy_id)
);
CREATE UNIQUE INDEX data_policy_name ON dados.data_policies(tenant_id,workspace_id,securable_kind,securable_id,name) WHERE deleted_at IS NULL;
ALTER TABLE dados.governed_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.governed_tags FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.governed_tags TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.data_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.data_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.data_policies TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON dados.governed_tags,dados.data_policies TO datacube_app;
RESET ROLE;
