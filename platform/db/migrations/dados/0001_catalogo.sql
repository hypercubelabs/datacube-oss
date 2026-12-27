-- dados/0001: logical catalogue of the Data group (DAT-32, A05).
-- Own schema and own owner (dados_owner: NOLOGIN, without BYPASSRLS), as ADR-20 commands. Every table has ENABLE
-- + FORCE ROW LEVEL SECURITY and policy by app.tenant_id. Each table is the canonical_storage of a group concept:
--   dados.datasets dataset DatasetVersion concept and the receipt of the
--   dados.lineage snapshot commit Lineage (events; only from known commit receipts)
--   dados.results concept result ResultPage temporary (metadata and typed lines)
--   dados.row_filters concept row-filter line filter definitions whose digest is the rowFilterDigest policy
-- The analytical snapshot itself (Iceberg/objetos) does not live here: the database keeps the record and the receipt (semantics.md).
-- This migration runs like the migrating role (superuser), such as fundacao/0001.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'dados_owner') THEN
    CREATE ROLE dados_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
ALTER ROLE dados_owner NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

CREATE SCHEMA dados AUTHORIZATION dados_owner;
-- The schema Data owner uses the fundacao.identifier domain (only USAGE in schema; no Foundation table).
GRANT USAGE ON SCHEMA fundacao TO dados_owner;

SET LOCAL ROLE dados_owner;

REVOKE ALL ON SCHEMA dados FROM PUBLIC;
GRANT USAGE ON SCHEMA dados TO datacube_app;

-- One line per dataset version = a snapshot commit. Immutable (the application only makes INSERT and SELECT).
-- The current snapshot of a dataset is the largest version_no; CAS by expected_snapshot_id is guaranteed by
-- datasets_linear_history (two versions do not leave the same snapshot). The commit receipt (CommitReceipt) is derevable
-- from this line: receipt_id, run, attempt, fencing_token, snapshot, checksums, committed_at, lineage_id, idempotency_key.
CREATE TABLE dados.datasets (
  tenant_id               fundacao.identifier NOT NULL,
  workspace_id            fundacao.identifier NOT NULL,
  dataset_id              fundacao.identifier NOT NULL,
  version_no              integer NOT NULL CHECK (version_no > 0),
  schema_def              jsonb NOT NULL CHECK (jsonb_typeof(schema_def) = 'object'),
  format                  text NOT NULL CHECK (format IN ('iceberg', 'parquet', 'csv', 'json')),
  snapshot_id             fundacao.identifier NOT NULL,
  snapshot_digest         text NOT NULL CHECK (snapshot_digest ~ '^sha256:[a-f0-9]{64}$'),
  expected_snapshot_id    fundacao.identifier,
  producer_run_id         fundacao.identifier NOT NULL,
  attempt_id              fundacao.identifier NOT NULL,
  fencing_token           bigint NOT NULL CHECK (fencing_token > 0),
  idempotency_key         text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  commit_digest           text NOT NULL CHECK (commit_digest ~ '^sha256:[a-f0-9]{64}$'),
  validated_output_digest text NOT NULL CHECK (validated_output_digest ~ '^sha256:[a-f0-9]{64}$'),
  receipt_id              fundacao.identifier NOT NULL,
  lineage_id              fundacao.identifier NOT NULL,
  classification          text NOT NULL CHECK (classification IN ('public', 'internal', 'restricted')),
  owner_subject_id        fundacao.identifier NOT NULL,
  quality                 text NOT NULL CHECK (quality IN ('passed', 'quarantined', 'unknown')),
  retention               jsonb NOT NULL CHECK (jsonb_typeof(retention) = 'object'),
  physical_binding        jsonb NOT NULL CHECK (jsonb_typeof(physical_binding) = 'object'),
  committed_by            fundacao.identifier NOT NULL,
  committed_at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, dataset_id, version_no),
  UNIQUE (tenant_id, workspace_id, dataset_id, snapshot_id),
  UNIQUE (tenant_id, workspace_id, receipt_id),
  UNIQUE (tenant_id, workspace_id, lineage_id),
  UNIQUE (tenant_id, workspace_id, dataset_id, committed_by, idempotency_key)
);
-- CAS in the database: snapshot-base (or none in the first commit) can only be used once per dataset.
CREATE UNIQUE INDEX datasets_linear_history ON dados.datasets (tenant_id, workspace_id, dataset_id, (coalesce(expected_snapshot_id::text, '')));

-- Linear events. Only exist linked to a known commit (the foreign key refuses the rest); inputs and outputs
-- save only SnapshotRef that the catalog knows, i.e. unknown reference never turns edge.
CREATE TABLE dados.lineage (
  tenant_id             fundacao.identifier NOT NULL,
  workspace_id          fundacao.identifier NOT NULL,
  lineage_id            fundacao.identifier NOT NULL,
  dataset_id            fundacao.identifier NOT NULL,
  version_no            integer NOT NULL,
  run_id                fundacao.identifier NOT NULL,
  attempt_id            fundacao.identifier NOT NULL,
  transformation_digest text NOT NULL CHECK (transformation_digest ~ '^sha256:[a-f0-9]{64}$'),
  inputs                jsonb NOT NULL CHECK (jsonb_typeof(inputs) = 'array'),
  outputs               jsonb NOT NULL CHECK (jsonb_typeof(outputs) = 'array'),
  columns               jsonb NOT NULL CHECK (jsonb_typeof(columns) = 'array'),
  completeness          text NOT NULL CHECK (completeness IN ('complete', 'partial', 'unknown')),
  observed_at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  policy_version        fundacao.identifier NOT NULL,
  recorded_by           fundacao.identifier NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, lineage_id),
  FOREIGN KEY (tenant_id, workspace_id, dataset_id, version_no) REFERENCES dados.datasets (tenant_id, workspace_id, dataset_id, version_no)
);
CREATE INDEX lineage_by_commit ON dados.lineage (tenant_id, workspace_id, dataset_id, version_no);

-- Temporary result: metadata and typed lines (TypedValue matrix). In production the large lines go to object
-- storage by reference; here the reading filters, orders and pages in SQL, with the policy already applied.
CREATE TABLE dados.results (
  tenant_id      fundacao.identifier NOT NULL,
  workspace_id   fundacao.identifier NOT NULL,
  result_id      fundacao.identifier NOT NULL,
  run            jsonb NOT NULL CHECK (jsonb_typeof(run) = 'object'),
  dataset_id     fundacao.identifier NOT NULL,
  snapshot       jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  snapshot_id    fundacao.identifier NOT NULL,
  schema_def     jsonb NOT NULL CHECK (jsonb_typeof(schema_def) = 'object'),
  row_data       jsonb NOT NULL CHECK (jsonb_typeof(row_data) = 'array'),
  row_count      integer NOT NULL CHECK (row_count >= 0),
  policy_version fundacao.identifier NOT NULL,
  byte_limit     integer NOT NULL CHECK (byte_limit BETWEEN 1 AND 104857600),
  created_by     fundacao.identifier NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at     timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, result_id),
  CONSTRAINT results_expiry CHECK (expires_at > created_at)
);
CREATE INDEX results_by_expiry ON dados.results (tenant_id, expires_at);

-- Line filter definition, addressed by the canonical digest (the same value as the policy carries).
CREATE TABLE dados.row_filters (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  filter_digest text NOT NULL CHECK (filter_digest ~ '^sha256:[a-f0-9]{64}$'),
  definition    jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  created_by    fundacao.identifier NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, filter_digest)
);

ALTER TABLE dados.datasets ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.datasets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.datasets
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE dados.lineage ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.lineage FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.lineage
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE dados.results ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.results FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.results
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE dados.row_filters ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.row_filters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.row_filters
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

-- Minimum privileges: versions, lineage and filters are immutable (INSERT and SELECT); results expire (DELETE).
GRANT SELECT, INSERT ON dados.datasets TO datacube_app;
GRANT SELECT, INSERT ON dados.lineage TO datacube_app;
GRANT SELECT, INSERT, DELETE ON dados.results TO datacube_app;
GRANT SELECT, INSERT ON dados.row_filters TO datacube_app;

RESET ROLE;
