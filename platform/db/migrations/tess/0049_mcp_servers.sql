-- DAT-206 T4.5a lets workspace administrators register remote MCP servers. Each entry describes an HTTP endpoint,
-- a vault reference for authentication and allowed outbound domains. The installation runs no server code locally.
-- Discovered tools remain disabled until an administrator approves the schema digest for use by Tess.
SET LOCAL ROLE tess_owner;

CREATE TABLE tess.mcp_servers (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  server_id     fundacao.identifier NOT NULL,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  url           text NOT NULL CHECK (char_length(url) BETWEEN 8 AND 2048),
  -- service_credential: a secret from the vault to all workspace; person_oauth: each person connects the token (tess.mcp_person_connections); none: open server.
  auth_kind     text NOT NULL CHECK (auth_kind IN ('none','service_credential','person_oauth')),
  secret_ref    jsonb CHECK (secret_ref IS NULL OR (jsonb_typeof(secret_ref) = 'object' AND secret_ref ?& ARRAY['provider','id','revision'])),
  egress_domains text[] NOT NULL CHECK (cardinality(egress_domains) BETWEEN 1 AND 16),
  state         text NOT NULL DEFAULT 'active' CHECK (state IN ('active','disabled')),
  last_sync_at  timestamptz,
  last_sync_status text NOT NULL DEFAULT 'never' CHECK (last_sync_status IN ('never','ok','error')),
  last_sync_error text CHECK (last_sync_error IS NULL OR char_length(last_sync_error) <= 64),
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by    text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, server_id),
  CHECK ((auth_kind = 'service_credential') = (secret_ref IS NOT NULL))
);

-- Tools discovered. `schema_digest` is the version: changes schema, name or description and revision ceases to be valid.
CREATE TABLE tess.mcp_tools (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  server_id     fundacao.identifier NOT NULL,
  tool_name     text NOT NULL CHECK (char_length(tool_name) BETWEEN 1 AND 128),
  capability_id text NOT NULL CHECK (capability_id ~ '^[A-Za-z][A-Za-z0-9_-]{0,63}$'),
  -- Version counter (sobe each digest change) and digest of the current content announced by the server.
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  schema_digest text NOT NULL,
  server_description text NOT NULL DEFAULT '' CHECK (char_length(server_description) <= 4000),
  input_schema  jsonb NOT NULL CHECK (jsonb_typeof(input_schema) = 'object' AND pg_column_size(input_schema) < 65536),
  -- pending_review: newly discovered (disabled); reviewed: revised in the current digest; schema_changed: server changed, turned off until new revision;
  -- removed: the server has stopped announcing.
  state         text NOT NULL DEFAULT 'pending_review' CHECK (state IN ('pending_review','reviewed','schema_changed','removed')),
  enabled       boolean NOT NULL DEFAULT false,
  -- Revision of admin; only valid for `reviewed_digest`.
  reviewed_digest text,
  review        jsonb CHECK (review IS NULL OR jsonb_typeof(review) = 'object'),
  reviewed_by   text,
  reviewed_at   timestamptz,
  discovered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, server_id, tool_name),
  UNIQUE (tenant_id, workspace_id, capability_id),
  FOREIGN KEY (tenant_id, workspace_id, server_id) REFERENCES tess.mcp_servers (tenant_id, workspace_id, server_id),
  -- Connected only with revision in the current digest.
  CHECK (NOT enabled OR (state = 'reviewed' AND reviewed_digest = schema_digest))
);

-- Token of each person to `person_oauth` server: only the reference to the vault, and only the person himself uses it.
CREATE TABLE tess.mcp_person_connections (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  server_id     fundacao.identifier NOT NULL,
  subject_id    text NOT NULL,
  secret_ref    jsonb NOT NULL CHECK (jsonb_typeof(secret_ref) = 'object' AND secret_ref ?& ARRAY['provider','id','revision']),
  state         text NOT NULL DEFAULT 'connected' CHECK (state IN ('connected','revoked')),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, server_id, subject_id),
  FOREIGN KEY (tenant_id, workspace_id, server_id) REFERENCES tess.mcp_servers (tenant_id, workspace_id, server_id)
);

-- Each tool call: durable receipt and stable key of idempotence. The result is (limited) to be quoted and reread by the person himself.
-- proposed: writing waiting for Approv; running: exited (or will leave) to the server; succeeded/failed: right outcome;
-- effect_uncertain: may have been applied and cannot be confirmed (it is never repeated alone); reconciled_*: pessoa/admin confirmed the outcome.
CREATE TABLE tess.mcp_calls (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  call_id       fundacao.identifier NOT NULL,
  server_id     fundacao.identifier NOT NULL,
  tool_name     text NOT NULL,
  capability_id text NOT NULL,
  tool_version  integer NOT NULL CHECK (tool_version > 0),
  schema_digest text NOT NULL,
  mode          text NOT NULL CHECK (mode IN ('read','write')),
  subject_id    text NOT NULL,
  invocation_id text,
  idempotency_key text NOT NULL,
  state         text NOT NULL CHECK (state IN ('proposed','executing','succeeded','failed','cancelled','rejected','effect_uncertain','reconciled_applied','reconciled_not_applied')),
  input         jsonb NOT NULL CHECK (jsonb_typeof(input) = 'object' AND pg_column_size(input) < 131072),
  input_digest  text NOT NULL,
  classification text NOT NULL DEFAULT 'internal' CHECK (classification IN ('public','internal','restricted')),
  -- Server result already limited and written; is DADO without authority.
  result        jsonb CHECK (result IS NULL OR pg_column_size(result) < 131072),
  receipt       jsonb CHECK (receipt IS NULL OR jsonb_typeof(receipt) = 'object'),
  failure_code  text CHECK (failure_code IS NULL OR char_length(failure_code) <= 64),
  attempts      integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at    timestamptz,
  finished_at   timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, call_id),
  UNIQUE (tenant_id, workspace_id, subject_id, idempotency_key),
  FOREIGN KEY (tenant_id, workspace_id, server_id) REFERENCES tess.mcp_servers (tenant_id, workspace_id, server_id)
);
CREATE INDEX mcp_calls_by_subject ON tess.mcp_calls (tenant_id, workspace_id, subject_id, created_at DESC);

ALTER TABLE tess.mcp_servers ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.mcp_servers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.mcp_servers
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON tess.mcp_servers TO datacube_app;
ALTER TABLE tess.mcp_tools ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.mcp_tools FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.mcp_tools
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON tess.mcp_tools TO datacube_app;
ALTER TABLE tess.mcp_person_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.mcp_person_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.mcp_person_connections
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON tess.mcp_person_connections TO datacube_app;
ALTER TABLE tess.mcp_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.mcp_calls FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.mcp_calls
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON tess.mcp_calls TO datacube_app;
RESET ROLE;
