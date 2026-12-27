-- DAT-248 (EXP): explorations and saved lists of Object Explorer, and personal folders where the person organizes them (as in Palantir Foundry).
-- Additive: two new tables, no changes in existing ones.
-- Folder: from one person only. RLS per tenant E per subject (app.subject) in every operation: no one sees, changes or deletes another person's folder.
-- Exploration/list: the owner is the one who created (INSERT only with the subject). Who else reads, edits or deletes is decided by the platform policy
-- (`exploration/<id>` rules of the permission service, Can view, Can edit, Can manage), checked in the application at each request, as in others
-- shareable resources; so reading and writing in the database are stuck to the tenant. The stored folder is always an owner folder.
SET LOCAL ROLE ontologia_owner;

CREATE TABLE ontologia.object_exploration_folders (
  tenant_id        fundacao.identifier NOT NULL,
  workspace_id     fundacao.identifier NOT NULL,
  folder_id        fundacao.identifier NOT NULL,
  owner_subject_id fundacao.identifier NOT NULL,
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
  revision         integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, folder_id)
);
-- Single name per person, without distinguishing capitals ("Loans" and "loans" are the same folder).
CREATE UNIQUE INDEX object_exploration_folders_name ON ontologia.object_exploration_folders (tenant_id, workspace_id, owner_subject_id, lower(name));

CREATE TABLE ontologia.object_explorations (
  tenant_id        fundacao.identifier NOT NULL,
  workspace_id     fundacao.identifier NOT NULL,
  exploration_id   fundacao.identifier NOT NULL,
  owner_subject_id fundacao.identifier NOT NULL,
  owner_kind       text NOT NULL CHECK (owner_kind IN ('human', 'service')),
  kind             text NOT NULL CHECK (kind IN ('exploration', 'list')),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
  type_id          fundacao.identifier NOT NULL,
  folder_id        fundacao.identifier,
  -- Search, filters, graphics, mode and set of departure (Search around), in the ObjectExplorationState format of the v1 contract.
  state            jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'),
  -- List: objects (server ids) of type; exploration: empty.
  object_ids       text[] NOT NULL DEFAULT '{}' CHECK (cardinality(object_ids) <= 10000),
  revision         integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by       fundacao.identifier NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, exploration_id),
  FOREIGN KEY (tenant_id, workspace_id, folder_id) REFERENCES ontologia.object_exploration_folders (tenant_id, workspace_id, folder_id),
  CHECK (kind = 'list' OR cardinality(object_ids) = 0)
);
CREATE INDEX object_explorations_by_owner ON ontologia.object_explorations (tenant_id, workspace_id, owner_subject_id, updated_at DESC);
CREATE INDEX object_explorations_by_folder ON ontologia.object_explorations (tenant_id, workspace_id, folder_id) WHERE folder_id IS NOT NULL;

ALTER TABLE ontologia.object_exploration_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.object_exploration_folders FORCE ROW LEVEL SECURITY;
CREATE POLICY folder_owner ON ontologia.object_exploration_folders
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND owner_subject_id = nullif(current_setting('app.subject', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND owner_subject_id = nullif(current_setting('app.subject', true), ''));

ALTER TABLE ontologia.object_explorations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.object_explorations FORCE ROW LEVEL SECURITY;
CREATE POLICY exploration_read ON ontologia.object_explorations FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY exploration_create ON ontologia.object_explorations FOR INSERT
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '') AND owner_subject_id = nullif(current_setting('app.subject', true), ''));
CREATE POLICY exploration_write ON ontologia.object_explorations FOR UPDATE
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY exploration_delete ON ontologia.object_explorations FOR DELETE
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT, DELETE ON ontologia.object_exploration_folders TO datacube_app;
GRANT UPDATE (name, revision, updated_at) ON ontologia.object_exploration_folders TO datacube_app;
GRANT SELECT, INSERT, DELETE ON ontologia.object_explorations TO datacube_app;
GRANT UPDATE (name, folder_id, state, object_ids, revision, updated_at, updated_by) ON ontologia.object_explorations TO datacube_app;
RESET ROLE;
