CREATE TABLE dados.zerobus_batches (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  batch_id fundacao.identifier NOT NULL,
  run_id fundacao.identifier,
  dataset_id fundacao.identifier NOT NULL,
  definition_digest text CHECK (definition_digest ~ '^sha256:[a-f0-9]{64}$'),
  staged_key text,
  size_bytes integer CHECK (size_bytes BETWEEN 1 AND 1048576),
  sha256 text CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  CHECK ((run_id IS NULL AND definition_digest IS NULL AND sha256 IS NULL AND size_bytes IS NULL) OR
         (run_id IS NOT NULL AND definition_digest IS NOT NULL AND sha256 IS NOT NULL AND size_bytes IS NOT NULL)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, batch_id),
  UNIQUE (tenant_id, workspace_id, run_id)
);
CREATE INDEX zerobus_batch_dataset ON dados.zerobus_batches (tenant_id, workspace_id, dataset_id, created_at);
ALTER TABLE dados.zerobus_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.zerobus_batches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.zerobus_batches USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON dados.zerobus_batches TO datacube_app;
