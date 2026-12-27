-- DAT-264 (CAT-19 and CAT-26): Storage location of Create schema and External volume, as in Databricks. The path (s3://bucket/caminho) is
-- below a live external location (CAT-01) and guard a location that authorized it: managed location of schema asks `use` in location (the
-- CREATE MANAGED STORAGE) and external volume also (CREATE EXTERNAL VOLUME). Additive: new columns, null or standard; no schema or
-- existing volume changes (all follow managed by the storage of the installation).
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.schemas
  ADD COLUMN storage_root text CHECK (storage_root IS NULL OR (length(storage_root) <= 1072 AND storage_root ~ '^s3://[a-z0-9][a-z0-9.-]{1,61}[a-z0-9](/[A-Za-z0-9_.-]+)*$')),
  ADD COLUMN storage_location_id fundacao.identifier,
  ADD CONSTRAINT schemas_storage_location CHECK ((storage_root IS NULL) = (storage_location_id IS NULL));

ALTER TABLE dados.volumes
  ADD COLUMN volume_type text NOT NULL DEFAULT 'MANAGED' CHECK (volume_type IN ('MANAGED','EXTERNAL')),
  ADD COLUMN storage_location text CHECK (storage_location IS NULL OR (length(storage_location) <= 1072 AND storage_location ~ '^s3://[a-z0-9][a-z0-9.-]{1,61}[a-z0-9](/[A-Za-z0-9_.-]+)*$')),
  ADD COLUMN external_location_id fundacao.identifier,
  ADD CONSTRAINT volumes_external_storage CHECK ((volume_type = 'EXTERNAL') = (storage_location IS NOT NULL) AND (storage_location IS NULL) = (external_location_id IS NULL));

-- Two external live volumes do not divide the same path (prefix overlap is conferred by the service, under the workspace lock).
CREATE UNIQUE INDEX volumes_live_storage_location ON dados.volumes (tenant_id, workspace_id, storage_location) WHERE storage_location IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX schemas_storage_location_id ON dados.schemas (tenant_id, workspace_id, storage_location_id) WHERE storage_location_id IS NOT NULL;
CREATE INDEX volumes_external_location_id ON dados.volumes (tenant_id, workspace_id, external_location_id) WHERE external_location_id IS NOT NULL AND deleted_at IS NULL;
RESET ROLE;
