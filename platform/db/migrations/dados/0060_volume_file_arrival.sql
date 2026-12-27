-- The order of arrival is given by the volume review, under the writing lock.
-- Existing files are zero-ordered and listed by the path.
ALTER TABLE dados.volume_entries ADD COLUMN volume_revision integer NOT NULL DEFAULT 0;
CREATE INDEX volume_entries_arrival
  ON dados.volume_entries (tenant_id,workspace_id,volume_id,volume_revision,path)
  WHERE entry_kind='file';
