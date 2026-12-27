-- DAT-176 T4: Tess capabilities catalog. Merge in main non-active capacity: activation is by workspace, done by admin, and each version of the
-- active set is immutable (only INSERT and SELECT), such as data policy sent to the cloud. Rollback = record a new version with the
-- capacity disabled or in the previous compatible version.
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.capability_activations (
  tenant_id    fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  version      integer NOT NULL CHECK (version > 0),
  -- [{id, version}]: only the capacities connected; absent = off.
  active       jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(active) = 'array' AND jsonb_array_length(active) <= 64),
  catalog_digest text NOT NULL,
  -- T4.4: optional decision maker (API). DESLIGADO by default; connecting is workspace admin decision.
  decider      boolean NOT NULL DEFAULT false,
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, workspace_id, version)
);
ALTER TABLE tess.capability_activations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.capability_activations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.capability_activations
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON tess.capability_activations TO datacube_app;

-- Proposals of writing capabilities (dashboard, connection, intake): only record for human Approv. Nothing is applied here.
CREATE TABLE tess.capability_proposals (
  tenant_id    fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  proposal_id  fundacao.identifier NOT NULL,
  capability_id text NOT NULL,
  capability_version integer NOT NULL CHECK (capability_version > 0),
  catalog_digest text NOT NULL,
  subject_id   text NOT NULL,
  invocation_id text,
  idempotency_key text NOT NULL,
  input        jsonb NOT NULL CHECK (jsonb_typeof(input) = 'object' AND pg_column_size(input) < 262144),
  input_digest text NOT NULL,
  preview_digest text NOT NULL,
  summary      text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 300),
  state        text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','approved','rejected','discarded')),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, proposal_id),
  UNIQUE (tenant_id, workspace_id, subject_id, idempotency_key)
);
ALTER TABLE tess.capability_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.capability_proposals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.capability_proposals
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON tess.capability_proposals TO datacube_app;
-- Only the state changes afterwards (human Approving of a proposal); the content and digests remain immutable.
GRANT UPDATE (state) ON tess.capability_proposals TO datacube_app;
RESET ROLE;
