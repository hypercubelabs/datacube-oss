SET LOCAL ROLE ontologia_owner;
ALTER TABLE ontologia.object_type_versions ADD COLUMN source_snapshots jsonb CHECK(source_snapshots IS NULL OR jsonb_typeof(source_snapshots)='array');
ALTER TABLE ontologia.projection_runs ADD COLUMN source_vector jsonb CHECK(source_vector IS NULL OR jsonb_typeof(source_vector)='array');
RESET ROLE;
