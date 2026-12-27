-- DAT-101 S2: invalidates decisions and cursors when changing governance without creating grants.
SET LOCAL ROLE fundacao_owner;
-- UDF scalar uses the unchanging record of artifacts; a parallel storage of functions is not born.
ALTER TABLE fundacao.artifacts DROP CONSTRAINT artifacts_kind_check;
ALTER TABLE fundacao.artifacts ADD CONSTRAINT artifacts_kind_check CHECK(kind IN('pipeline','query','notebook','app','ontology','action','agent','evaluation_suite','runtime','release','model','skill','function'));
CREATE TABLE fundacao.policy_epochs (
  tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,
  revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0),
  PRIMARY KEY(tenant_id,workspace_id)
);
ALTER TABLE fundacao.policy_epochs ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.policy_epochs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.policy_epochs TO datacube_app,fundacao_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
  WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON fundacao.policy_epochs TO datacube_app;
CREATE FUNCTION fundacao.tag_policy_epoch() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,fundacao AS $$
BEGIN
  IF NEW.section='tags' AND NEW.resource_kind IN ('catalog','schema','dataset','column','volume','view','function','model') THEN
    INSERT INTO fundacao.policy_epochs(tenant_id,workspace_id,revision)
      SELECT NEW.tenant_id,NEW.workspace_id,1 WHERE EXISTS(SELECT 1 FROM fundacao.policy_epochs WHERE tenant_id=NEW.tenant_id AND workspace_id IN(NEW.workspace_id,'metastore'))
      ON CONFLICT(tenant_id,workspace_id) DO UPDATE SET revision=fundacao.policy_epochs.revision+1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tag_policy_epoch AFTER INSERT OR UPDATE OF value ON fundacao.object_metadata FOR EACH ROW EXECUTE FUNCTION fundacao.tag_policy_epoch();
RESET ROLE;
