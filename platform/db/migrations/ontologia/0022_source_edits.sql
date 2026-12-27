-- Origin property editing by Action (pilot validation). Edition state of the concept ontology-object, canonical_storage: ontologia.objects.
-- As in Palantir Foundry (standard strategy "Apply user edits"), the user edition is stored on the object itself and is above the
-- source value: `properties` guard the effective value and `edited_properties` says which properties of ORIGEM have user editing.
-- the edited value of these properties when the source table changes; the source table is never rewritten.
ALTER TABLE ontologia.objects ADD COLUMN edited_properties text[] NOT NULL DEFAULT '{}';
ALTER TABLE ontologia.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.objects FORCE ROW LEVEL SECURITY;
GRANT UPDATE (edited_properties) ON ontologia.objects TO datacube_app;
