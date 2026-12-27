-- DAT-264 (CAT-26): external volume files in external location buffer.
--  - storage_credentials wins the compatible S3 server from the access key (endpoint, region, path-style), as the Object storage connection; without
--    endpoint the credentials continues to be valid for the rest, but the external volume files are neither read nor saved.
--  - external_volume_operations: Each list, download, send or delete is an execution of the S3 function of Object storage in the isolated machine, by
--    output gateway, with the vault key. The line holds the operation to volume, location, credentials (review) and exact configuration that the server has
--    set up; dispatcher and gateway check everything again. The result is from the person who asked.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.storage_credentials
  ADD COLUMN endpoint text CHECK (endpoint IS NULL OR (length(endpoint) <= 300 AND endpoint ~ '^https?://[a-z0-9][a-z0-9.-]{0,252}(:[0-9]{1,5})?/?$')),
  ADD COLUMN region text CHECK (region IS NULL OR region ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,31}$'),
  ADD COLUMN path_style boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT storage_credentials_s3_server CHECK ((endpoint IS NULL) = (region IS NULL) AND (endpoint IS NULL OR credential_type = 'access_key'));

CREATE TABLE dados.external_volume_operations (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, operation_id fundacao.identifier NOT NULL,
  volume_id fundacao.identifier NOT NULL, location_id fundacao.identifier NOT NULL, credential_id fundacao.identifier NOT NULL,
  credential_revision integer NOT NULL CHECK (credential_revision > 0),
  kind text NOT NULL CHECK (kind IN ('list','read','write','delete')),
  path text NOT NULL CHECK (length(path) <= 1024),
  request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object'),
  principal jsonb NOT NULL CHECK (jsonb_typeof(principal) = 'object'),
  run_id fundacao.identifier NOT NULL, definition_digest text NOT NULL,
  report jsonb, report_attempt_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, operation_id),
  UNIQUE (tenant_id, workspace_id, run_id),
  FOREIGN KEY (tenant_id, workspace_id, volume_id) REFERENCES dados.volumes (tenant_id, workspace_id, volume_id),
  FOREIGN KEY (tenant_id, workspace_id, location_id) REFERENCES dados.external_locations (tenant_id, workspace_id, location_id),
  FOREIGN KEY (tenant_id, workspace_id, credential_id) REFERENCES dados.storage_credentials (tenant_id, workspace_id, credential_id)
);
CREATE INDEX external_volume_operations_volume ON dados.external_volume_operations (tenant_id, workspace_id, volume_id, created_at);
ALTER TABLE dados.external_volume_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.external_volume_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.external_volume_operations USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON dados.external_volume_operations TO datacube_app;

RESET ROLE;
