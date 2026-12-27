-- fundacao/0006: execution (DAT-34, A06). An execution record for the entire product (ADR-17): fundacao.runs.
-- Tables: engines, compute_pools, articles (defined and runtime published), runs, run_attempts (tempt and lease)
-- and secret (SecretRef local encrypted). System role: datacube_system (ADR-20, decision 7), NOLOGIN here;
-- login is enabled by the bootstrap of the installation, such as the application.
-- The owner is fundacao_owner (without BYPASSRLS) and FORCE RLS is valid for all tables, by tenant.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'datacube_system') THEN
    CREATE ROLE datacube_system NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
ALTER ROLE datacube_system NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

SET LOCAL ROLE fundacao_owner;

-- Execution engine (EngineAdapter v1). Registered by the installation from adapters/engines/<motor>/adapter.json.
CREATE TABLE fundacao.engines (
  tenant_id    fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  engine_id    fundacao.identifier NOT NULL,
  capabilities jsonb NOT NULL CHECK (jsonb_typeof(capabilities) = 'object'),
  state        text NOT NULL DEFAULT 'enabled' CHECK (state IN ('enabled', 'disabled')),
  revision     integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, engine_id)
);

-- Computer Pool (ComputePool v1): admission limits and budget limit per run.
CREATE TABLE fundacao.compute_pools (
  tenant_id           fundacao.identifier NOT NULL,
  workspace_id        fundacao.identifier NOT NULL,
  pool_id             fundacao.identifier NOT NULL,
  engine_id           fundacao.identifier NOT NULL,
  state               text NOT NULL CHECK (state IN ('starting', 'ready', 'draining', 'stopped', 'failed')),
  max_concurrent_runs integer NOT NULL CHECK (max_concurrent_runs BETWEEN 1 AND 10000),
  max_queued_runs     integer NOT NULL CHECK (max_queued_runs BETWEEN 0 AND 100000),
  budget              jsonb NOT NULL CHECK (jsonb_typeof(budget) = 'object'),
  revision            integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, pool_id),
  FOREIGN KEY (tenant_id, workspace_id, engine_id) REFERENCES fundacao.engines (tenant_id, workspace_id, engine_id)
);

-- Published and immutable artifact (ArtifactManifest v1): executable definitions and runtimes. The body (content) is optional
-- and, when it exists, the manifestor digest is the SHA-256 of its UTF-8 bytes: which runs is exactly what was published.
CREATE TABLE fundacao.artifacts (
  tenant_id    fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  artifact_id  fundacao.identifier NOT NULL,
  version      fundacao.identifier NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('pipeline', 'query', 'notebook', 'app', 'ontology', 'action', 'agent', 'evaluation_suite', 'runtime', 'release', 'model', 'skill')),
  manifest     jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'object'),
  content      text CHECK (length(content) <= 262144),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, artifact_id, version),
  CONSTRAINT artifacts_content_digest CHECK (content IS NULL OR manifest ->> 'digest' = 'sha256:' || encode(sha256(convert_to(content, 'UTF8')), 'hex'))
);
CREATE INDEX artifacts_digest ON fundacao.artifacts (tenant_id, workspace_id, (manifest ->> 'digest'));

-- Run record (Run v1). spec is the server mounted ExecutionSpec; the client never sends it.
CREATE TABLE fundacao.runs (
  tenant_id       fundacao.identifier NOT NULL,
  workspace_id    fundacao.identifier NOT NULL,
  run_id          fundacao.identifier NOT NULL,
  state           text NOT NULL CHECK (state IN ('accepted', 'queued', 'preparing', 'running', 'committing', 'succeeded', 'cancel_requested', 'failed', 'canceled', 'expired')),
  revision        integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  engine_id       fundacao.identifier NOT NULL,
  pool_id         fundacao.identifier NOT NULL,
  subject_id      fundacao.identifier NOT NULL,
  spec            jsonb NOT NULL CHECK (jsonb_typeof(spec) = 'object'),
  spec_digest     text NOT NULL CHECK (spec_digest ~ '^sha256:[a-f0-9]{64}$'),
  request_id      fundacao.identifier NOT NULL,
  trace_id        fundacao.identifier NOT NULL,
  attempt_count   integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  -- Last fencing token issued; each new attempt receives counter + 1 (increases without returning, never reuses).
  fencing_counter bigint NOT NULL DEFAULT 0 CHECK (fencing_counter BETWEEN 0 AND 9007199254740991),
  cancel_reason   text CHECK (cancel_reason IN ('user', 'timeout', 'policy_revoked', 'quota')),
  failure         jsonb CHECK (jsonb_typeof(failure) = 'object'),
  receipt         jsonb CHECK (jsonb_typeof(receipt) = 'object'),
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  queued_at       timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at     timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, run_id),
  FOREIGN KEY (tenant_id, workspace_id, engine_id) REFERENCES fundacao.engines (tenant_id, workspace_id, engine_id),
  FOREIGN KEY (tenant_id, workspace_id, pool_id) REFERENCES fundacao.compute_pools (tenant_id, workspace_id, pool_id),
  -- No partial receipt: only the completed run has a receipt, and every completed run has a receipt.
  CONSTRAINT runs_receipt_iff_succeeded CHECK ((state = 'succeeded') = (receipt IS NOT NULL)),
  CONSTRAINT runs_failure_when_failed CHECK (state NOT IN ('failed', 'expired') OR failure IS NOT NULL),
  CONSTRAINT runs_finished_iff_terminal CHECK ((state IN ('succeeded', 'failed', 'canceled', 'expired')) = (finished_at IS NOT NULL)),
  CONSTRAINT runs_queued_has_position CHECK (state <> 'queued' OR queued_at IS NOT NULL)
);
CREATE INDEX runs_queue ON fundacao.runs (tenant_id, pool_id, queued_at, run_id) WHERE state = 'queued';
CREATE INDEX runs_pending ON fundacao.runs (tenant_id, workspace_id, pool_id) WHERE state IN ('accepted', 'queued', 'preparing', 'running', 'committing', 'cancel_requested');
CREATE INDEX runs_owner ON fundacao.runs (tenant_id, workspace_id, subject_id, created_at DESC);

-- Attempted and leaase (Attempt and Lease v1). Zero worker_id = created attempt (retry) that no worker has yet removed.
CREATE TABLE fundacao.run_attempts (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  run_id        fundacao.identifier NOT NULL,
  attempt_id    fundacao.identifier NOT NULL,
  number        integer NOT NULL CHECK (number BETWEEN 1 AND 2147483647),
  fencing_token bigint NOT NULL CHECK (fencing_token BETWEEN 1 AND 9007199254740991),
  state         text NOT NULL CHECK (state IN ('preparing', 'running', 'committing', 'succeeded', 'failed', 'canceled', 'expired')),
  worker_id     fundacao.identifier,
  -- Whoever withdrew the attempt (service account): only it renews the lease and confirms.
  claimed_by    fundacao.identifier,
  issued_at     timestamptz NOT NULL,
  heartbeat_at  timestamptz NOT NULL,
  expires_at    timestamptz NOT NULL,
  -- Absolute limit of attempt (budget.timeoutSeconds + slack): none of the heartbeat passes from it.
  deadline_at   timestamptz NOT NULL,
  started_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at   timestamptz,
  outcome       text CHECK (outcome IN ('succeeded', 'user_error', 'oom', 'cpu', 'output_limit', 'timeout', 'infra', 'canceled', 'lease_expired')),
  result_digest text CHECK (result_digest ~ '^sha256:[a-f0-9]{64}$'),
  PRIMARY KEY (tenant_id, workspace_id, run_id, attempt_id),
  UNIQUE (tenant_id, workspace_id, run_id, number),
  UNIQUE (tenant_id, workspace_id, run_id, fencing_token),
  FOREIGN KEY (tenant_id, workspace_id, run_id) REFERENCES fundacao.runs (tenant_id, workspace_id, run_id),
  CONSTRAINT attempts_claim_pair CHECK ((worker_id IS NULL) = (claimed_by IS NULL)),
  CONSTRAINT attempts_finished_iff_terminal CHECK ((state IN ('succeeded', 'failed', 'canceled', 'expired')) = (finished_at IS NOT NULL))
);
-- At most one live attempt for run: two do not coexist either by race between reconciler and worker.
CREATE UNIQUE INDEX run_attempts_one_live ON fundacao.run_attempts (tenant_id, workspace_id, run_id) WHERE state IN ('preparing', 'running', 'committing');
CREATE INDEX run_attempts_lease ON fundacao.run_attempts (expires_at) WHERE state IN ('preparing', 'running') AND worker_id IS NOT NULL;

-- Local SecretRef (local provider). The value is never clear: AES-256-GCM with the installation key, AAD attached to the reference.
CREATE TABLE fundacao.secrets (
  tenant_id    fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  provider     fundacao.identifier NOT NULL,
  secret_id    fundacao.identifier NOT NULL,
  revision     fundacao.identifier NOT NULL,
  key_id       text NOT NULL CHECK (key_id ~ '^[a-f0-9]{16}$'),
  nonce        bytea NOT NULL CHECK (octet_length(nonce) = 12),
  ciphertext   bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 17 AND 65552),
  created_by   fundacao.identifier NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at   timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, provider, secret_id, revision)
);

ALTER TABLE fundacao.engines ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.engines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.engines
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE fundacao.compute_pools ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.compute_pools FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.compute_pools
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE fundacao.artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.artifacts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.artifacts
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE fundacao.runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.runs
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE fundacao.run_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.run_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.run_attempts
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE fundacao.secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.secrets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.secrets
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

-- Minimum privileges of the application (never DELETE: the execution history is only-insert/status update).
GRANT SELECT, INSERT ON fundacao.engines TO datacube_app;
GRANT UPDATE (capabilities, state, revision) ON fundacao.engines TO datacube_app;
GRANT SELECT, INSERT ON fundacao.compute_pools TO datacube_app;
GRANT UPDATE (state, max_concurrent_runs, max_queued_runs, budget, revision) ON fundacao.compute_pools TO datacube_app;
-- Published artifact is immutable: only INSERT and SELECT.
GRANT SELECT, INSERT ON fundacao.artifacts TO datacube_app;
GRANT SELECT, INSERT ON fundacao.runs TO datacube_app;
GRANT UPDATE (state, revision, attempt_count, fencing_counter, cancel_reason, failure, receipt, queued_at, updated_at, finished_at) ON fundacao.runs TO datacube_app;
GRANT SELECT, INSERT ON fundacao.run_attempts TO datacube_app;
GRANT UPDATE (state, worker_id, claimed_by, issued_at, heartbeat_at, expires_at, deadline_at, finished_at, outcome, result_digest) ON fundacao.run_attempts TO datacube_app;
-- Secret review is immutable; revoking is the only UPDATE.
GRANT SELECT, INSERT ON fundacao.secrets TO datacube_app;
GRANT UPDATE (revoked_at) ON fundacao.secrets TO datacube_app;

-- System role (reconciliator and dispatcher discover work on all tenants). Read-only access to scheduling columns:
-- no spec, main, secret or receipt. All writing happens later, in the tenant transaction, with the role of
-- the application. Explicit exception to RLS by tenant, limited to these two tables and SELECT.
GRANT USAGE ON SCHEMA fundacao TO datacube_system;
CREATE POLICY system_scan ON fundacao.runs FOR SELECT TO datacube_system USING (true);
CREATE POLICY system_scan ON fundacao.run_attempts FOR SELECT TO datacube_system USING (true);
GRANT SELECT (tenant_id, workspace_id, run_id, state, pool_id, queued_at) ON fundacao.runs TO datacube_system;
GRANT SELECT (tenant_id, workspace_id, run_id, attempt_id, state, worker_id, expires_at, deadline_at) ON fundacao.run_attempts TO datacube_system;

RESET ROLE;
