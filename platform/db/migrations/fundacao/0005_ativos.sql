-- fundacao/0005: Workspace assets and versions (DAT-32, logical catalog).
-- fundacao.assets guard WorkspaceAsset (paste, dataset, pipeline...) and fundacao.versions guard the Version of an asset.
-- Both belong to the concepts already registered workspace-asset and version. Tenant and workspace always come from the
-- session; the RLS isolates by tenant (as in other tables) and the code filters the workspace.
-- Exclusion is tombstone (deleted_at) until the deletion task exists; the line is never deleted by the application.

SET LOCAL ROLE fundacao_owner;

CREATE TABLE fundacao.assets (
  tenant_id        fundacao.identifier NOT NULL,
  workspace_id     fundacao.identifier NOT NULL,
  asset_id         fundacao.identifier NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('folder', 'dataset', 'pipeline', 'query', 'notebook', 'app', 'ontology', 'agent', 'action')),
  parent_id        fundacao.identifier,
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 256),
  owner_subject_id fundacao.identifier NOT NULL,
  classification   text NOT NULL CHECK (classification IN ('public', 'internal', 'restricted')),
  -- Monotonous revision: Active ETag and search index source_revision. Go up every change (name, version, snapshot).
  revision         integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at       timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, asset_id),
  FOREIGN KEY (tenant_id, workspace_id, parent_id) REFERENCES fundacao.assets (tenant_id, workspace_id, asset_id),
  CONSTRAINT assets_not_own_parent CHECK (parent_id IS DISTINCT FROM asset_id)
);
CREATE INDEX assets_parent ON fundacao.assets (tenant_id, workspace_id, parent_id);

CREATE TABLE fundacao.versions (
  tenant_id       fundacao.identifier NOT NULL,
  workspace_id    fundacao.identifier NOT NULL,
  asset_id        fundacao.identifier NOT NULL,
  version_no      integer NOT NULL CHECK (version_no > 0),
  branch          fundacao.identifier NOT NULL,
  state           text NOT NULL CHECK (state IN ('draft', 'published', 'retired')),
  parent_no       integer,
  manifest_digest text NOT NULL CHECK (manifest_digest ~ '^sha256:[a-f0-9]{64}$'),
  published_at    timestamptz,
  created_by      fundacao.identifier NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, asset_id, version_no),
  FOREIGN KEY (tenant_id, workspace_id, asset_id) REFERENCES fundacao.assets (tenant_id, workspace_id, asset_id),
  FOREIGN KEY (tenant_id, workspace_id, asset_id, parent_no) REFERENCES fundacao.versions (tenant_id, workspace_id, asset_id, version_no),
  CONSTRAINT versions_published CHECK (state <> 'published' OR published_at IS NOT NULL),
  CONSTRAINT versions_parent_before CHECK (parent_no IS NULL OR parent_no < version_no)
);
-- Linear history by branch: two versions of the same branch do not have the same parent. It is the guarantee, in the database, of the CAS branch.
CREATE UNIQUE INDEX versions_branch_linear ON fundacao.versions (tenant_id, workspace_id, asset_id, branch, (coalesce(parent_no, 0)));

ALTER TABLE fundacao.assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.assets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.assets
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE fundacao.versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.versions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT ON fundacao.assets TO datacube_app;
-- parent_id stays out: moving active would require checking cycle and there is still no operation to do so.
GRANT UPDATE (name, classification, revision, updated_at, deleted_at) ON fundacao.assets TO datacube_app;
-- Published version is immutable: only INSERT and SELECT.
GRANT SELECT, INSERT ON fundacao.versions TO datacube_app;

RESET ROLE;
