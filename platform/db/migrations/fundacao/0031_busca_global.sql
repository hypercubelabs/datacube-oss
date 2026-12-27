-- DAT-81: Metadata derived for global search. The activity is in user_activity,
-- per subject; it is united only in reading and is never copied to the shared index.
SET LOCAL ROLE fundacao_owner;

ALTER TABLE fundacao.search_index
  ADD COLUMN owner_subject_id fundacao.identifier,
  ADD COLUMN resource_path text CHECK (resource_path IS NULL OR length(resource_path) BETWEEN 1 AND 32768),
  ADD COLUMN source_updated_at timestamptz;

CREATE INDEX search_index_global_filter
  ON fundacao.search_index (tenant_id, workspace_id, resource_kind, owner_subject_id, source_updated_at DESC);

ALTER TABLE fundacao.search_index FORCE ROW LEVEL SECURITY;
GRANT UPDATE (owner_subject_id, resource_path, source_updated_at) ON fundacao.search_index TO datacube_app;
RESET ROLE;
