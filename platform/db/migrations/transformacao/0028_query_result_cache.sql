-- DAT-92: SQL result candidate index. Do not replicate lines: data continue in dados.results, by Catalog.
-- A candidate is born hanging on the admitted run and only the publisher makes it ready.
SET LOCAL ROLE transformacao_owner;

CREATE TABLE transformacao.query_result_cache (
  tenant_id       fundacao.identifier NOT NULL,
  workspace_id    fundacao.identifier NOT NULL,
  fingerprint     text NOT NULL CHECK (fingerprint ~ '^sha256:[a-f0-9]{64}$'),
  query_ref       jsonb NOT NULL CHECK (jsonb_typeof(query_ref) = 'object'),
  run_id          fundacao.identifier NOT NULL,
  origin_run_id   fundacao.identifier NOT NULL,
  state           text NOT NULL CHECK (state IN ('pending', 'ready', 'failed')),
  output_digest   text,
  output_bytes    bigint CHECK (output_bytes IS NULL OR output_bytes BETWEEN 0 AND 104857600),
  expires_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  ready_at        timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, fingerprint),
  UNIQUE (tenant_id, workspace_id, run_id),
  CHECK ((state = 'ready') = (output_digest IS NOT NULL AND output_bytes IS NOT NULL AND expires_at IS NOT NULL AND ready_at IS NOT NULL)),
  CHECK (state <> 'ready' OR origin_run_id = run_id)
);

CREATE INDEX query_result_cache_workspace_expiry ON transformacao.query_result_cache (tenant_id, workspace_id, expires_at, created_at);
ALTER TABLE transformacao.query_result_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.query_result_cache FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.query_result_cache
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON transformacao.query_result_cache TO datacube_app;

RESET ROLE;
