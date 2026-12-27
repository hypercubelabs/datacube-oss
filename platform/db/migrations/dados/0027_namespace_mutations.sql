-- S3: The physical identities of datasets do not change when namespace changes.
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.schemas DROP CONSTRAINT schemas_tenant_id_workspace_id_catalog_name_fkey;
ALTER TABLE dados.table_names DROP CONSTRAINT table_names_tenant_id_workspace_id_catalog_name_schema_nam_fkey;
ALTER TABLE dados.table_column_metadata DROP CONSTRAINT table_column_metadata_tenant_id_workspace_id_catalog_name__fkey;
ALTER TABLE dados.volumes DROP CONSTRAINT volumes_tenant_id_workspace_id_catalog_name_schema_name_fkey;
ALTER TABLE dados.schemas ADD CONSTRAINT schemas_catalog_fk FOREIGN KEY(tenant_id,workspace_id,catalog_name) REFERENCES dados.catalogs(tenant_id,workspace_id,catalog_name) ON UPDATE CASCADE;
ALTER TABLE dados.table_names ADD CONSTRAINT table_names_schema_fk FOREIGN KEY(tenant_id,workspace_id,catalog_name,schema_name) REFERENCES dados.schemas(tenant_id,workspace_id,catalog_name,schema_name) ON UPDATE CASCADE;
ALTER TABLE dados.table_column_metadata ADD CONSTRAINT column_metadata_table_fk FOREIGN KEY(tenant_id,workspace_id,catalog_name,schema_name,table_name) REFERENCES dados.table_names(tenant_id,workspace_id,catalog_name,schema_name,table_name) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE dados.volumes ADD CONSTRAINT volumes_schema_fk FOREIGN KEY(tenant_id,workspace_id,catalog_name,schema_name) REFERENCES dados.schemas(tenant_id,workspace_id,catalog_name,schema_name) ON UPDATE CASCADE;
-- Tombstones keep uploads and the physical queue, but they stop holding a deleted schema.
ALTER TABLE dados.volumes ALTER COLUMN catalog_name DROP NOT NULL,ALTER COLUMN schema_name DROP NOT NULL;
ALTER TABLE dados.volumes ADD CONSTRAINT volumes_live_namespace CHECK((catalog_name IS NULL)=(schema_name IS NULL) AND (deleted_at IS NOT NULL OR catalog_name IS NOT NULL));
ALTER TABLE dados.dropped_tables ADD COLUMN namespace_deleted_at timestamptz;
GRANT DELETE ON dados.catalogs,dados.schemas TO datacube_app;
GRANT UPDATE(catalog_name) ON dados.catalogs TO datacube_app;
GRANT UPDATE(catalog_name,schema_name) ON dados.schemas TO datacube_app;
GRANT UPDATE(catalog_name,schema_name,table_name) ON dados.table_names TO datacube_app;
GRANT UPDATE(catalog_name,schema_name,table_name,namespace_deleted_at) ON dados.dropped_tables TO datacube_app;
GRANT UPDATE(inputs,outputs,columns,completeness) ON dados.lineage TO datacube_app;
RESET ROLE;
