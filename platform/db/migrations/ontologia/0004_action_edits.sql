-- DAT-108. Local edition state of the concept ontology-object, canonical_storage: ontologia.objects.
-- The projection does not erase objects created by Action or resurrect business exclusions.
ALTER TABLE ontologia.objects ADD COLUMN action_origin text NOT NULL DEFAULT 'projection'
  CHECK (action_origin IN ('projection', 'created', 'deleted'));
ALTER TABLE ontologia.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.objects FORCE ROW LEVEL SECURITY;
GRANT UPDATE (action_origin) ON ontologia.objects TO datacube_app;
