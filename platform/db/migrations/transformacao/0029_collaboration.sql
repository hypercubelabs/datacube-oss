-- DAT-93. Collaboration in queries and notebooks: comments (threads and answers) and presence per beat.
-- Single piece by kind (query?notebook) and resource_id. No line here grants access: read and comment go through the `read` policy of the resource (foundation).
-- Deleted comment is logical deleted (deleted_at); text is saved, API returns null.
-- The presence is UNLOGGED (ephemeral, survives multiple API replicas, disappears after server drop) and expires in 45 seconds on reading.
SET LOCAL ROLE transformacao_owner;
CREATE TABLE transformacao.comment_threads (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  thread_id fundacao.identifier NOT NULL,
  kind text NOT NULL CHECK (kind IN ('query', 'notebook')),
  resource_id fundacao.identifier NOT NULL,
  anchor jsonb CHECK (anchor IS NULL OR (jsonb_typeof(anchor) = 'object' AND octet_length(anchor::text) <= 2048)),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'resolved')),
  resolved_by fundacao.identifier, resolved_at timestamptz,
  created_by fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, thread_id),
  CHECK ((state = 'resolved') = (resolved_by IS NOT NULL AND resolved_at IS NOT NULL))
);
CREATE INDEX comment_threads_by_resource ON transformacao.comment_threads (tenant_id, workspace_id, kind, resource_id, state, created_at, thread_id);
CREATE TABLE transformacao.comments (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  comment_id fundacao.identifier NOT NULL, thread_id fundacao.identifier NOT NULL,
  author_id fundacao.identifier NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  edited_at timestamptz, deleted_at timestamptz, deleted_by fundacao.identifier,
  PRIMARY KEY (tenant_id, workspace_id, comment_id),
  FOREIGN KEY (tenant_id, workspace_id, thread_id) REFERENCES transformacao.comment_threads,
  CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))
);
CREATE INDEX comments_by_thread ON transformacao.comments (tenant_id, workspace_id, thread_id, created_at, comment_id);
CREATE UNLOGGED TABLE transformacao.resource_presence (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  kind text NOT NULL CHECK (kind IN ('query', 'notebook')),
  resource_id fundacao.identifier NOT NULL, subject_id fundacao.identifier NOT NULL,
  last_seen_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, kind, resource_id, subject_id)
);
ALTER TABLE transformacao.comment_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.comment_threads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.comment_threads
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON transformacao.comment_threads TO datacube_app;
ALTER TABLE transformacao.comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.comments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.comments
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON transformacao.comments TO datacube_app;
ALTER TABLE transformacao.resource_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.resource_presence FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.resource_presence
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON transformacao.resource_presence TO datacube_app;
RESET ROLE;
