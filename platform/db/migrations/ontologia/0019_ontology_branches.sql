-- DAT-131: ontology branches. The RASCUNHOS guard branch (the complete definition that would turn the next version) of object types,
-- interfaces and Action types; nothing from here is read by the main. Merge calls the owners services and creates new versions in the main.
-- Additive: three new tables, no changes in existing ones.
SET LOCAL ROLE ontologia_owner;

-- A branch (and its merge proposal when opened). Not deleted: Discard or merge only changes the state.
CREATE TABLE ontologia.ontology_branches (
  tenant_id            fundacao.identifier NOT NULL,
  workspace_id         fundacao.identifier NOT NULL,
  branch_id            fundacao.identifier NOT NULL CHECK (branch_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'),
  name                 text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description          text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  state                text NOT NULL CHECK (state IN ('open', 'in_review', 'changes_requested', 'approved', 'merged', 'discarded')),
  revision             integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  proposal_title       text CHECK (proposal_title IS NULL OR length(proposal_title) BETWEEN 1 AND 120),
  proposal_description text CHECK (proposal_description IS NULL OR length(proposal_description) <= 2000),
  proposal_by          fundacao.identifier,
  proposal_at          timestamptz,
  approvals            jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(approvals) = 'array'),
  merged_versions      jsonb CHECK (merged_versions IS NULL OR jsonb_typeof(merged_versions) = 'array'),
  created_by           fundacao.identifier NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_by            fundacao.identifier,
  closed_at            timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, branch_id)
);
CREATE INDEX ontology_branches_by_state ON ontologia.ontology_branches (tenant_id, workspace_id, state, updated_at DESC);

-- Draft of a feature within the branch. base_version is the main version of the draft supported (nil = new resource).
CREATE TABLE ontologia.ontology_branch_changes (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  branch_id     fundacao.identifier NOT NULL,
  resource_kind text NOT NULL CHECK (resource_kind IN ('object-type', 'interface', 'action-type')),
  resource_id   fundacao.identifier NOT NULL,
  change        text NOT NULL CHECK (change IN ('create', 'update')),
  base_version  integer CHECK (base_version IS NULL OR base_version > 0),
  draft         jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object'),
  draft_digest  text NOT NULL CHECK (draft_digest ~ '^sha256:[a-f0-9]{64}$'),
  updated_by    fundacao.identifier NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, branch_id, resource_kind, resource_id),
  FOREIGN KEY (tenant_id, workspace_id, branch_id) REFERENCES ontologia.ontology_branches (tenant_id, workspace_id, branch_id),
  CONSTRAINT ontology_branch_changes_base CHECK ((change = 'create') = (base_version IS NULL))
);

-- Branch time line: comments, revisions and milestones. Immutable.
CREATE TABLE ontologia.ontology_branch_activity (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  branch_id     fundacao.identifier NOT NULL,
  activity_id   uuid NOT NULL DEFAULT gen_random_uuid(),
  seq           bigint GENERATED ALWAYS AS IDENTITY,
  kind          text NOT NULL CHECK (kind IN ('created', 'changed', 'reverted', 'rebased', 'proposal_opened', 'comment', 'approved', 'changes_requested', 'merged', 'merge_failed', 'discarded')),
  subject_id    fundacao.identifier NOT NULL,
  message       text NOT NULL DEFAULT '' CHECK (length(message) <= 2000),
  resource_kind text CHECK (resource_kind IS NULL OR resource_kind IN ('object-type', 'interface', 'action-type')),
  resource_id   fundacao.identifier,
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, branch_id, activity_id),
  FOREIGN KEY (tenant_id, workspace_id, branch_id) REFERENCES ontologia.ontology_branches (tenant_id, workspace_id, branch_id)
);
CREATE INDEX ontology_branch_activity_order ON ontologia.ontology_branch_activity (tenant_id, workspace_id, branch_id, seq);

ALTER TABLE ontologia.ontology_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.ontology_branches FORCE ROW LEVEL SECURITY;
ALTER TABLE ontologia.ontology_branch_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.ontology_branch_changes FORCE ROW LEVEL SECURITY;
ALTER TABLE ontologia.ontology_branch_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.ontology_branch_activity FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.ontology_branches USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY tenant_isolation ON ontologia.ontology_branch_changes USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY tenant_isolation ON ontologia.ontology_branch_activity USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON ontologia.ontology_branches TO datacube_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ontologia.ontology_branch_changes TO datacube_app;
GRANT SELECT, INSERT ON ontologia.ontology_branch_activity TO datacube_app;
RESET ROLE;
