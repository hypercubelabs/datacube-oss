-- DAT-101 C-C: identity of the logical table survives new generations and UNDROP.
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.table_names ADD COLUMN table_id text NOT NULL DEFAULT ('tbl:'||gen_random_uuid()::text);
ALTER TABLE dados.table_names ADD UNIQUE(tenant_id,table_id);
ALTER TABLE dados.table_names ADD COLUMN metadata_updated_by fundacao.identifier;
ALTER TABLE dados.table_names ADD COLUMN metadata_updated_at timestamptz;
ALTER TABLE dados.dropped_tables ADD COLUMN table_id text NOT NULL DEFAULT ('tbl:'||gen_random_uuid()::text);
ALTER TABLE dados.dropped_tables ADD UNIQUE(tenant_id,table_id);
ALTER TABLE dados.dropped_tables ADD COLUMN metadata_updated_by fundacao.identifier;
ALTER TABLE dados.dropped_tables ADD COLUMN metadata_updated_at timestamptz;
CREATE FUNCTION dados.table_identity_immutable() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
 IF NEW.table_id IS DISTINCT FROM OLD.table_id THEN RAISE EXCEPTION 'table identity is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER table_identity_immutable BEFORE UPDATE OF table_id ON dados.table_names FOR EACH ROW EXECUTE FUNCTION dados.table_identity_immutable();
CREATE TRIGGER dropped_table_identity_immutable BEFORE UPDATE OF table_id ON dados.dropped_tables FOR EACH ROW EXECUTE FUNCTION dados.table_identity_immutable();
GRANT UPDATE(metadata_updated_by,metadata_updated_at) ON dados.table_names TO datacube_app;
RESET ROLE;
