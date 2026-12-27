-- DAT-227: widget versioned metadata; executable artifact does not change.
SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.queries ADD COLUMN parameter_labels jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(parameter_labels)='object');
-- The table keeps FORCE RLS and the append-only grants existing.
RESET ROLE;
