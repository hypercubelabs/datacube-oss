-- DAT-110: Immutable metadata of executable versions and link of each definition.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.runtime_versions (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  name fundacao.identifier NOT NULL,
  version fundacao.identifier NOT NULL,
  descriptor jsonb NOT NULL CHECK (jsonb_typeof(descriptor)='object' AND descriptor->>'name'=name AND descriptor->>'version'=version),
  retired_at timestamptz,
  PRIMARY KEY (tenant_id,workspace_id,name,version),
  FOREIGN KEY (tenant_id,workspace_id,name,version) REFERENCES fundacao.artifacts(tenant_id,workspace_id,artifact_id,version)
);
CREATE TABLE fundacao.runtime_bindings (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  definition_id fundacao.identifier NOT NULL,
  definition_version fundacao.identifier NOT NULL,
  runtime_name fundacao.identifier NOT NULL,
  runtime_version fundacao.identifier NOT NULL,
  PRIMARY KEY (tenant_id,workspace_id,definition_id,definition_version),
  FOREIGN KEY (tenant_id,workspace_id,definition_id,definition_version) REFERENCES fundacao.artifacts(tenant_id,workspace_id,artifact_id,version),
  FOREIGN KEY (tenant_id,workspace_id,runtime_name,runtime_version) REFERENCES fundacao.runtime_versions(tenant_id,workspace_id,name,version)
);
ALTER TABLE fundacao.runtime_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.runtime_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.runtime_versions USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE fundacao.runtime_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.runtime_bindings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.runtime_bindings USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
-- Neither the application can exchange descriptor or link of a published version.
GRANT SELECT,INSERT ON fundacao.runtime_versions,fundacao.runtime_bindings TO datacube_app;
GRANT UPDATE(retired_at) ON fundacao.runtime_versions TO datacube_app;
CREATE FUNCTION fundacao.check_runtime_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM fundacao.runtime_versions WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND name=NEW.runtime_name AND version=NEW.runtime_version AND retired_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'runtime indisponível' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_runtime_binding BEFORE INSERT ON fundacao.runtime_bindings FOR EACH ROW EXECUTE FUNCTION fundacao.check_runtime_binding();
CREATE FUNCTION fundacao.check_runtime_retirement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.retired_at IS NOT NULL OR NEW.retired_at IS NULL OR (OLD.name='python-3.12' AND OLD.version='1') OR (OLD.name='duckdb' AND OLD.version='1') OR
    EXISTS(SELECT 1 FROM fundacao.runtime_bindings WHERE tenant_id=OLD.tenant_id AND workspace_id=OLD.workspace_id AND runtime_name=OLD.name AND runtime_version=OLD.version) OR
    EXISTS(SELECT 1 FROM fundacao.runs WHERE tenant_id=OLD.tenant_id AND workspace_id=OLD.workspace_id AND spec->'runtime'->>'id'=OLD.name AND spec->'runtime'->>'version'=OLD.version)
  THEN RAISE EXCEPTION 'runtime em uso ou imutável' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_runtime_retirement BEFORE UPDATE ON fundacao.runtime_versions FOR EACH ROW EXECUTE FUNCTION fundacao.check_runtime_retirement();
RESET ROLE;
