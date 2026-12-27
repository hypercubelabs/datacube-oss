-- DAT-55: recent user bookmarks (concept favorites-recents, canonical_storage fundacao.user_activity).
-- One line per subject, type of activity (favorite .cent) and resource. Only subject_id and resource reference (type and id): no title, name or content of item
-- (the title comes from the item owner in reading, after checking the current policy of the person). `at` is the opening moment (cent, rounded to minute) or the favorite.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.user_activity (
  tenant_id     fundacao.identifier NOT NULL,
  workspace_id  fundacao.identifier NOT NULL,
  subject_id    fundacao.identifier NOT NULL,
  activity      text NOT NULL CHECK (activity IN ('favorite', 'recent')),
  resource_kind fundacao.identifier NOT NULL,
  resource_id   fundacao.identifier NOT NULL,
  at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Steady position to paginate (the line keeps the number when it is updated; the order is by `at` and then by it).
  seq           bigint GENERATED ALWAYS AS IDENTITY,
  PRIMARY KEY (tenant_id, workspace_id, subject_id, activity, resource_kind, resource_id)
);
CREATE INDEX user_activity_by_time ON fundacao.user_activity (tenant_id, workspace_id, subject_id, activity, at DESC, seq DESC);
ALTER TABLE fundacao.user_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.user_activity FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.user_activity
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON fundacao.user_activity TO datacube_app;
RESET ROLE;
