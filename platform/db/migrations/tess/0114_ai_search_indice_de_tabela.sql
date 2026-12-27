SET LOCAL ROLE tess_owner;
ALTER TABLE tess.semantic_indexes
 ADD COLUMN error_message text,
 ADD COLUMN last_synced_at timestamptz,
 ADD COLUMN row_count integer,
 ADD COLUMN chunk_count integer NOT NULL DEFAULT 0;
ALTER TABLE tess.semantic_searches ADD COLUMN error_message text;
RESET ROLE;
