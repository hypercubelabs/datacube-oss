-- File sending in parts by screen (Add data › Create table). The installation gateway refuses body above 1 MiB, then the browser sends the file in
-- parts up to 512 KiB, in order; each part goes to the storage of objects (ingestion staging) and the database guard only session: connector, name, size
-- announced, how many bytes have arrived and, after `complete`, the upload (dados.imports) that the file turned. Bytes never enter the database. Additive.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.ingestion_uploads (
  tenant_id      fundacao.identifier NOT NULL,
  workspace_id   fundacao.identifier NOT NULL,
  upload_id      fundacao.identifier NOT NULL,
  connector_id   fundacao.identifier NOT NULL,
  file_name      text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  -- 16 MiB: the worker input file limit (workers/python/worker.py), the same as DATACUBE_INGEST_MAX_FILE_BYTES.
  size_bytes     bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 16777216),
  -- SHA-256 announced by sender (optional): in `complete`, file mounted with another hash is rejected.
  sha256         text CHECK (sha256 IS NULL OR sha256 ~ '^[a-f0-9]{64}$'),
  received_bytes bigint NOT NULL DEFAULT 0 CHECK (received_bytes >= 0 AND received_bytes <= size_bytes),
  state          text NOT NULL CHECK (state IN ('open', 'completed', 'aborted', 'expired')),
  import_id      fundacao.identifier,
  created_by     fundacao.identifier NOT NULL,
  revision       integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  expires_at     timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, upload_id),
  FOREIGN KEY (tenant_id, workspace_id, connector_id) REFERENCES dados.connectors (tenant_id, workspace_id, connector_id),
  FOREIGN KEY (tenant_id, workspace_id, import_id) REFERENCES dados.imports (tenant_id, workspace_id, import_id),
  CHECK ((state = 'completed') = (import_id IS NOT NULL))
);
-- Sweeping of abandoned sessions (the worker of ingestion erases the parts and marks `expired`).
CREATE INDEX ingestion_uploads_open ON dados.ingestion_uploads (tenant_id, expires_at) WHERE state = 'open';

ALTER TABLE dados.ingestion_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.ingestion_uploads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.ingestion_uploads USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON dados.ingestion_uploads TO datacube_app;
GRANT UPDATE (received_bytes, state, import_id, revision, updated_at) ON dados.ingestion_uploads TO datacube_app;
RESET ROLE;
