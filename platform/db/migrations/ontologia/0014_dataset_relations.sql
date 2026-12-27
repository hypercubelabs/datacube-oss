-- DAT-114: attributes of relationships materialized by dataset; the canonical table already has FORCE RLS.
SET LOCAL ROLE ontologia_owner;
ALTER TABLE ontologia.relations ADD COLUMN backing_dataset_id fundacao.identifier;
ALTER TABLE ontologia.relations ADD COLUMN backing_properties jsonb;
ALTER TABLE ontologia.relations ADD COLUMN backing_snapshot jsonb;
ALTER TABLE ontologia.relations ADD CONSTRAINT relation_backing_complete CHECK (
  (backing_dataset_id IS NULL AND backing_properties IS NULL AND backing_snapshot IS NULL) OR
  (backing_dataset_id IS NOT NULL AND backing_properties IS NOT NULL AND backing_snapshot IS NOT NULL AND jsonb_typeof(backing_properties) = 'object' AND jsonb_typeof(backing_snapshot) = 'object')
);
GRANT UPDATE (backing_dataset_id, backing_properties, backing_snapshot) ON ontologia.relations TO datacube_app;
RESET ROLE;
