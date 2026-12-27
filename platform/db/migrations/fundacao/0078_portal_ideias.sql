-- DAT-248 (E6-20): Ideas Portal of workspace, such as the portal of ideas of Databricks. An idea (title, description, state) and votes, one per person.
-- Who is from workspace sends and votes; only the workspace administrator changes the state (the application checks). Nothing is deleted by the application:
-- The idea stays, the vote comes out when the person withdraws it.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.ideas (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  idea_id fundacao.identifier NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 200),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 10000),
  state text NOT NULL DEFAULT 'needs_review' CHECK (state IN ('needs_review', 'future_consideration', 'planned', 'shipped', 'will_not_implement', 'already_exists')),
  created_by fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state_changed_by fundacao.identifier,
  state_changed_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (tenant_id, workspace_id, idea_id),
  CHECK ((state_changed_by IS NULL) = (state_changed_at IS NULL))
);
CREATE INDEX ideas_by_time ON fundacao.ideas (tenant_id, workspace_id, created_at DESC, idea_id DESC);
CREATE TABLE fundacao.idea_votes (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  idea_id fundacao.identifier NOT NULL,
  subject_id fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, idea_id, subject_id),
  FOREIGN KEY (tenant_id, workspace_id, idea_id) REFERENCES fundacao.ideas (tenant_id, workspace_id, idea_id)
);
CREATE INDEX idea_votes_recent ON fundacao.idea_votes (tenant_id, workspace_id, idea_id, created_at DESC);
ALTER TABLE fundacao.ideas ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.ideas FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.ideas
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE fundacao.idea_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.idea_votes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.idea_votes
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON fundacao.ideas TO datacube_app;
GRANT UPDATE (state, state_changed_by, state_changed_at, updated_at, revision) ON fundacao.ideas TO datacube_app;
GRANT SELECT, INSERT, DELETE ON fundacao.idea_votes TO datacube_app;
RESET ROLE;
