-- dados/0002: File ingestion (DAT-38, A08).
-- Two tables of the Data group, each canonical_storage of a concept that already had owner:
--   dados.connectors concept ConnectorSpec connector file (CSV and Parquet): destination, Brazilian parameters, expected columns and
--   dados.imports key concept import a file send: the receipt (IngestionReceipt), the validation report with the quarantine already drafted, executions
--                                         validation and load decision on schema change and published snapshot
-- The file itself does NOT live here: it is in the storage status (SHA-256 checked), and the database only keeps the digest and key. The report brings up to a maximum
-- of 200 quarantine lines, with value only of the declared columns and never of the sensitive ones; the reading still goes through dataset reading policy.
-- This migration runs like the migrating role (superuser), such as dados/0001.

SET LOCAL ROLE dados_owner;

CREATE TABLE dados.connectors (
  tenant_id        fundacao.identifier NOT NULL,
  workspace_id     fundacao.identifier NOT NULL,
  connector_id     fundacao.identifier NOT NULL,
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  adapter          text NOT NULL CHECK (adapter = 'file'),
  -- Destination dataset ATUAL: a "new version" of schema creates another dataset and the connector starts pointing at it.
  dataset_id       fundacao.identifier NOT NULL,
  schema_version   fundacao.identifier NOT NULL,
  classification   text NOT NULL CHECK (classification IN ('public', 'internal', 'restricted')),
  -- ConnectorSpec of the v1 contract (without reference, which the server mounts): mode, drift policy, deduplication key and `file` (FileConnectorParams).
  spec             jsonb NOT NULL CHECK (jsonb_typeof(spec) = 'object'),
  revision         integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  owner_subject_id fundacao.identifier NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, connector_id),
  UNIQUE (tenant_id, workspace_id, connector_id, dataset_id)
);
CREATE INDEX connectors_by_dataset ON dados.connectors (tenant_id, workspace_id, dataset_id);
CREATE INDEX connectors_by_creation ON dados.connectors (tenant_id, workspace_id, created_at DESC, connector_id);

CREATE TABLE dados.imports (
  tenant_id          fundacao.identifier NOT NULL,
  workspace_id       fundacao.identifier NOT NULL,
  import_id          fundacao.identifier NOT NULL,
  connector_id       fundacao.identifier NOT NULL,
  -- Connector destination dataset at the time of shipment.
  dataset_id         fundacao.identifier NOT NULL,
  file_name          text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  file_size          bigint NOT NULL CHECK (file_size >= 0),
  file_format        text NOT NULL CHECK (file_format IN ('csv', 'parquet')),
  file_sha256        text NOT NULL CHECK (file_sha256 ~ '^[a-f0-9]{64}$'),
  -- Object key in staging; null in duplicate (the identical content is not saved again).
  staged_key         text CHECK (staged_key IS NULL OR length(staged_key) BETWEEN 1 AND 1024),
  subject_id         fundacao.identifier NOT NULL,
  -- Main that executes the sending steps (the server mounted it): the one from whom it sent and, after the decision on the change of schema, the one from whom it decided.
  principal          jsonb NOT NULL CHECK (jsonb_typeof(principal) = 'object'),
  -- FileConnectorParams exactly as it was for this shipment (the connector can evolve later).
  config             jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  state              text NOT NULL CHECK (state IN ('validating', 'drift_pending', 'ready', 'publishing', 'published', 'duplicate', 'discarded', 'rejected', 'failed')),
  reason             text CHECK (reason IS NULL OR reason IN ('arquivo_invalido', 'codificacao_invalida', 'cabecalho_invalido', 'linhas_demais', 'saida_grande_demais', 'nenhuma_linha_valida', 'schema_recusado', 'execucao_falhou', 'politica_revogada', 'base_mudou', 'descartado_pela_pessoa')),
  decision           text CHECK (decision IS NULL OR decision IN ('evolve', 'new_version', 'reject')),
  decided_by         fundacao.identifier,
  duplicate_of       fundacao.identifier,
  validate_run_id    fundacao.identifier,
  publish_run_id     fundacao.identifier,
  -- Dataset where the load publishes (the connector, or the new dataset of the "new version").
  target_dataset_id  fundacao.identifier,
  -- Validation report (connector function): counts, candidate columns, schema changes and quarantine JÁ REDIGIDA. Never file.
  report             jsonb CHECK (report IS NULL OR jsonb_typeof(report) = 'object'),
  accepted_digest    text CHECK (accepted_digest IS NULL OR accepted_digest ~ '^sha256:[a-f0-9]{64}$'),
  -- True when the connector has already received the result of the publication (evolved columns, new dataset): the application happens only once.
  applied            boolean NOT NULL DEFAULT false,
  -- Publication result: SnapshotRef of snapshot, label of the dataset version and id of the catalog lineage event.
  snapshot           jsonb CHECK (snapshot IS NULL OR jsonb_typeof(snapshot) = 'object'),
  dataset_version    text,
  lineage_id         fundacao.identifier,
  schema_version     fundacao.identifier,
  revision           integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, import_id),
  FOREIGN KEY (tenant_id, workspace_id, connector_id) REFERENCES dados.connectors (tenant_id, workspace_id, connector_id),
  CONSTRAINT imports_duplicate_points_back CHECK ((state = 'duplicate') = (duplicate_of IS NOT NULL)),
  CONSTRAINT imports_staged_unless_duplicate CHECK ((state = 'duplicate') = (staged_key IS NULL)),
  CONSTRAINT imports_published_has_snapshot CHECK (state <> 'published' OR (snapshot IS NOT NULL AND lineage_id IS NOT NULL)),
  CONSTRAINT imports_validated_has_digest CHECK (state NOT IN ('drift_pending', 'ready', 'publishing', 'published') OR accepted_digest IS NOT NULL)
);
CREATE INDEX imports_by_file ON dados.imports (tenant_id, workspace_id, connector_id, file_sha256);
CREATE INDEX imports_by_creation ON dados.imports (tenant_id, workspace_id, created_at DESC, import_id);
CREATE INDEX imports_by_validate_run ON dados.imports (tenant_id, workspace_id, validate_run_id) WHERE validate_run_id IS NOT NULL;
CREATE INDEX imports_by_publish_run ON dados.imports (tenant_id, workspace_id, publish_run_id) WHERE publish_run_id IS NOT NULL;
CREATE INDEX imports_by_target ON dados.imports (tenant_id, workspace_id, target_dataset_id) WHERE state IN ('ready', 'publishing');

ALTER TABLE dados.connectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.connectors FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.connectors
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE dados.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.imports
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

-- Minimum privileges: nothing is deleted (the exclusion is from the ledger). The connector only changes the destination, schema and specification; the upload only
-- moves from state and accumulates result, and what identifies the file (name, size, format, hash, who sent, configuration) is recorded once.
GRANT SELECT, INSERT ON dados.connectors TO datacube_app;
GRANT UPDATE (dataset_id, schema_version, spec, revision, updated_at) ON dados.connectors TO datacube_app;
GRANT SELECT, INSERT ON dados.imports TO datacube_app;
GRANT UPDATE (state, reason, decision, decided_by, principal, validate_run_id, publish_run_id, target_dataset_id, report, accepted_digest, applied, snapshot, dataset_version, lineage_id, schema_version, revision, updated_at) ON dados.imports TO datacube_app;

RESET ROLE;
