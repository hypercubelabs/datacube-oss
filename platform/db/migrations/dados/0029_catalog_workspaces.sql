-- DAT-101 C-A: a catalog identity without moving datasets, grants or snapshots.
-- The tenant is the initial metastore. workspace_id remains the legacy canonical address.
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.catalogs ADD COLUMN catalog_id text;
ALTER TABLE dados.catalogs ADD COLUMN public_name text;
ALTER TABLE dados.catalogs ADD COLUMN isolation_mode text NOT NULL DEFAULT 'isolated' CHECK(isolation_mode IN ('open','isolated'));
ALTER TABLE dados.catalogs ADD COLUMN binding_revision integer NOT NULL DEFAULT 1 CHECK(binding_revision>0);
RESET ROLE;
UPDATE dados.catalogs SET catalog_id='cat:'||md5(tenant_id||E'\n'||workspace_id||E'\n'||catalog_name);
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.catalogs ALTER COLUMN catalog_id SET NOT NULL;
ALTER TABLE dados.catalogs ADD UNIQUE(tenant_id,catalog_id);

CREATE TABLE dados.catalog_aliases(
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  alias text NOT NULL CHECK(alias ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
  catalog_id text NOT NULL,
  PRIMARY KEY(tenant_id,workspace_id,alias),
  FOREIGN KEY(tenant_id,catalog_id) REFERENCES dados.catalogs(tenant_id,catalog_id) ON DELETE CASCADE
);
CREATE TABLE dados.catalog_workspace_bindings(
  tenant_id fundacao.identifier NOT NULL,
  catalog_id text NOT NULL,
  consumer_workspace_id fundacao.identifier NOT NULL,
  access text NOT NULL CHECK(access IN ('read_write','read_only')),
  updated_by fundacao.identifier NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(tenant_id,catalog_id,consumer_workspace_id),
  FOREIGN KEY(tenant_id,catalog_id) REFERENCES dados.catalogs(tenant_id,catalog_id) ON DELETE CASCADE
);
ALTER TABLE dados.catalog_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.catalog_aliases FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.catalog_workspace_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.catalog_workspace_bindings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.catalog_aliases
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON dados.catalog_workspace_bindings
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
-- The migration runners run with the RLS from the tenant, even in the backfill. No workspace gains access in the upgrade.
RESET ROLE;
INSERT INTO dados.catalog_aliases SELECT tenant_id,workspace_id,catalog_name,catalog_id FROM dados.catalogs;
INSERT INTO dados.catalog_workspace_bindings(tenant_id,catalog_id,consumer_workspace_id,access,updated_by)
 SELECT tenant_id,catalog_id,workspace_id,'read_write',owner_subject_id FROM dados.catalogs;
DO $migration$
DECLARE c record; candidate text; suffix integer;
BEGIN
 FOR c IN SELECT tenant_id,workspace_id,catalog_name,catalog_id FROM dados.catalogs ORDER BY tenant_id,catalog_name,workspace_id LOOP
  candidate:=CASE WHEN c.catalog_name='workspace' THEN 'workspace_'||md5(c.catalog_id||':default') ELSE c.catalog_name END; suffix:=0;
  WHILE EXISTS(SELECT 1 FROM dados.catalogs d WHERE d.tenant_id=c.tenant_id AND d.catalog_id<>c.catalog_id AND (d.catalog_name=candidate OR d.public_name=candidate)) LOOP
   candidate:=left(c.catalog_name,27)||'_'||md5(c.catalog_id||':'||suffix::text); suffix:=suffix+1;
  END LOOP;
  UPDATE dados.catalogs SET public_name=candidate WHERE tenant_id=c.tenant_id AND catalog_id=c.catalog_id;
 END LOOP;
END $migration$;
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.catalogs ALTER COLUMN public_name SET NOT NULL;
ALTER TABLE dados.catalogs ADD CHECK(public_name ~ '^[a-z0-9][a-z0-9_]{0,62}$');
CREATE UNIQUE INDEX catalog_public_name ON dados.catalogs(tenant_id,public_name);
-- Origin persists after supersession, DROP and namespace deletion: it never goes back to dataset without catalog.
ALTER TABLE dados.datasets ADD COLUMN catalog_origin_id text;
ALTER TABLE dados.datasets ADD COLUMN producer_workspace_id fundacao.identifier;
ALTER TABLE dados.lineage ADD COLUMN run_workspace_id fundacao.identifier;
RESET ROLE;
UPDATE dados.datasets SET producer_workspace_id=workspace_id;
UPDATE dados.lineage SET run_workspace_id=workspace_id;
WITH RECURSIVE origins AS (
 SELECT t.tenant_id,t.workspace_id,t.dataset_id,c.catalog_id FROM dados.table_names t JOIN dados.catalogs c
  ON c.tenant_id=t.tenant_id AND c.workspace_id=t.workspace_id AND c.catalog_name=t.catalog_name
 UNION SELECT d.tenant_id,d.workspace_id,d.dataset_id,o.catalog_id FROM dados.datasets d JOIN origins o
  ON o.tenant_id=d.tenant_id AND o.workspace_id=d.workspace_id AND d.superseded_by=o.dataset_id
) UPDATE dados.datasets d SET catalog_origin_id=o.catalog_id FROM origins o WHERE d.tenant_id=o.tenant_id AND d.workspace_id=o.workspace_id AND d.dataset_id=o.dataset_id;
SET LOCAL ROLE dados_owner;
CREATE FUNCTION dados.dataset_catalog_origin() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
 IF TG_OP='UPDATE' AND OLD.catalog_origin_id IS NOT NULL AND NEW.catalog_origin_id IS DISTINCT FROM OLD.catalog_origin_id THEN
  RAISE EXCEPTION 'catalog origin is immutable' USING ERRCODE='23514';
 END IF;
 NEW.catalog_origin_id:=coalesce(
  (SELECT c.catalog_id FROM dados.table_names t JOIN dados.catalogs c ON c.tenant_id=t.tenant_id AND c.workspace_id=t.workspace_id AND c.catalog_name=t.catalog_name
    WHERE t.tenant_id=NEW.tenant_id AND t.workspace_id=NEW.workspace_id AND t.dataset_id=NEW.dataset_id),
  (SELECT d.catalog_origin_id FROM dados.datasets d WHERE d.tenant_id=NEW.tenant_id AND d.workspace_id=NEW.workspace_id AND d.dataset_id=NEW.dataset_id AND d.catalog_origin_id IS NOT NULL LIMIT 1));
 IF TG_OP='INSERT' THEN NEW.producer_workspace_id:=coalesce(NEW.producer_workspace_id,NEW.workspace_id); END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER dataset_catalog_origin BEFORE INSERT OR UPDATE OF catalog_origin_id ON dados.datasets FOR EACH ROW EXECUTE FUNCTION dados.dataset_catalog_origin();
CREATE FUNCTION dados.table_catalog_origin() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE origin text;
BEGIN
 origin := (SELECT catalog_id FROM dados.catalogs WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND catalog_name=NEW.catalog_name);
 IF origin IS NULL THEN RAISE EXCEPTION 'catalog origin missing' USING ERRCODE='23503'; END IF;
 IF EXISTS(SELECT 1 FROM dados.datasets WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND dataset_id=NEW.dataset_id AND catalog_origin_id IS NOT NULL AND catalog_origin_id<>origin) THEN
  RAISE EXCEPTION 'dataset belongs to another catalog' USING ERRCODE='23514';
 END IF;
 UPDATE dados.datasets SET catalog_origin_id=origin WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND dataset_id=NEW.dataset_id AND catalog_origin_id IS NULL;
 RETURN NEW;
END $fn$;
CREATE TRIGGER table_catalog_origin AFTER INSERT OR UPDATE OF dataset_id ON dados.table_names FOR EACH ROW EXECUTE FUNCTION dados.table_catalog_origin();
GRANT UPDATE(catalog_origin_id) ON dados.datasets TO datacube_app;

-- Legacy INSERTs and bootstrap also produce secure identity, aliases and bond.
CREATE FUNCTION dados.catalog_identity_insert() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE previous dados.catalogs; candidate text; suffix integer:=0;
BEGIN
 previous := (SELECT c FROM dados.catalogs c WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND catalog_name=NEW.catalog_name);
 IF previous.catalog_id IS NOT NULL THEN
  NEW.catalog_id:=previous.catalog_id; NEW.public_name:=previous.public_name; RETURN NEW;
 END IF;
 NEW.catalog_id:=coalesce(NEW.catalog_id,'cat:'||replace(gen_random_uuid()::text,'-',''));
 NEW.public_name:=coalesce(NEW.public_name,NEW.catalog_name);
 IF NEW.catalog_name='workspace' THEN
  candidate:='workspace_'||md5(NEW.catalog_id||':default');
  WHILE EXISTS(SELECT 1 FROM dados.catalog_aliases a WHERE a.tenant_id=NEW.tenant_id AND a.alias=candidate)
   OR EXISTS(SELECT 1 FROM dados.catalogs c WHERE c.tenant_id=NEW.tenant_id AND c.public_name=candidate) LOOP
   candidate:='workspace_'||md5(NEW.catalog_id||':'||suffix::text); suffix:=suffix+1;
  END LOOP;
  NEW.public_name:=candidate;
 ELSIF EXISTS(SELECT 1 FROM dados.catalog_aliases a WHERE a.tenant_id=NEW.tenant_id AND a.alias=NEW.public_name) THEN
  RAISE EXCEPTION 'catalog name reserved' USING ERRCODE='23505';
 END IF;
 NEW.isolation_mode:=CASE WHEN NEW.catalog_name='workspace' THEN 'isolated' ELSE 'open' END;
 RETURN NEW;
END $fn$;
CREATE TRIGGER catalog_identity_insert BEFORE INSERT ON dados.catalogs FOR EACH ROW EXECUTE FUNCTION dados.catalog_identity_insert();
CREATE FUNCTION dados.catalog_identity_created() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
 INSERT INTO dados.catalog_aliases VALUES(NEW.tenant_id,NEW.workspace_id,NEW.catalog_name,NEW.catalog_id);
 INSERT INTO dados.catalog_workspace_bindings(tenant_id,catalog_id,consumer_workspace_id,access,updated_by)
 VALUES(NEW.tenant_id,NEW.catalog_id,NEW.workspace_id,'read_write',NEW.owner_subject_id);
 RETURN NEW;
END $fn$;
CREATE TRIGGER catalog_identity_created AFTER INSERT ON dados.catalogs FOR EACH ROW EXECUTE FUNCTION dados.catalog_identity_created();
CREATE FUNCTION dados.catalog_identity_rename() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE candidate text; suffix integer:=0;
BEGIN
 IF NEW.catalog_name=OLD.catalog_name THEN RETURN NEW; END IF;
 IF NEW.catalog_name<>'workspace' AND (EXISTS(SELECT 1 FROM dados.catalog_aliases WHERE tenant_id=NEW.tenant_id AND alias=NEW.catalog_name AND catalog_id<>NEW.catalog_id)
  OR EXISTS(SELECT 1 FROM dados.catalogs WHERE tenant_id=NEW.tenant_id AND public_name=NEW.catalog_name AND catalog_id<>NEW.catalog_id)) THEN
  RAISE EXCEPTION 'catalog name reserved' USING ERRCODE='23505';
 END IF;
 candidate:=CASE WHEN NEW.catalog_name='workspace' THEN 'workspace_'||md5(NEW.catalog_id||':default') ELSE NEW.catalog_name END;
 IF NEW.catalog_name='workspace' THEN
  WHILE EXISTS(SELECT 1 FROM dados.catalog_aliases a WHERE a.tenant_id=NEW.tenant_id AND a.alias=candidate AND a.catalog_id<>NEW.catalog_id)
   OR EXISTS(SELECT 1 FROM dados.catalogs c WHERE c.tenant_id=NEW.tenant_id AND c.public_name=candidate AND c.catalog_id<>NEW.catalog_id) LOOP
   candidate:='workspace_'||md5(NEW.catalog_id||':'||suffix::text); suffix:=suffix+1;
  END LOOP;
 END IF;
 NEW.public_name:=candidate;
 RETURN NEW;
END $fn$;
CREATE TRIGGER catalog_identity_rename BEFORE UPDATE OF catalog_name ON dados.catalogs FOR EACH ROW EXECUTE FUNCTION dados.catalog_identity_rename();
CREATE FUNCTION dados.catalog_alias_renamed() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
 IF NEW.catalog_name=OLD.catalog_name THEN RETURN NEW; END IF;
 DELETE FROM dados.catalog_aliases WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND alias=OLD.catalog_name AND catalog_id=NEW.catalog_id;
 INSERT INTO dados.catalog_aliases VALUES(NEW.tenant_id,NEW.workspace_id,NEW.catalog_name,NEW.catalog_id);
 RETURN NEW;
END $fn$;
CREATE TRIGGER catalog_alias_renamed AFTER UPDATE OF catalog_name ON dados.catalogs FOR EACH ROW EXECUTE FUNCTION dados.catalog_alias_renamed();
GRANT SELECT,INSERT,DELETE ON dados.catalog_aliases TO datacube_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON dados.catalog_workspace_bindings TO datacube_app;
GRANT UPDATE(public_name,isolation_mode,binding_revision) ON dados.catalogs TO datacube_app;
RESET ROLE;
