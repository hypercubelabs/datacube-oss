-- Endpoints administered by the Foundation. The index and search continue in their canonical service.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.ai_search_endpoints (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  endpoint_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z0-9_.-]{1,50}$'),
  owner_subject_id fundacao.identifier NOT NULL,
  owner_kind text NOT NULL CHECK (owner_kind IN ('human', 'service')),
  index_ids text[] NOT NULL DEFAULT '{}' CHECK (cardinality(index_ids) <= 8),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, endpoint_id)
);
CREATE UNIQUE INDEX ai_search_endpoint_active_name
  ON fundacao.ai_search_endpoints (tenant_id, workspace_id, name) WHERE deleted_at IS NULL;
ALTER TABLE fundacao.ai_search_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.ai_search_endpoints FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.ai_search_endpoints
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON fundacao.ai_search_endpoints TO datacube_app;
GRANT UPDATE (name, index_ids, revision, updated_at, deleted_at) ON fundacao.ai_search_endpoints TO datacube_app;
RESET ROLE;
