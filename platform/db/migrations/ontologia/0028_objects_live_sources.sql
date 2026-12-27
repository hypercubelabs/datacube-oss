-- ontologia/0028 (DAT-297): Partial index to find the sources of living objects of a type without reading the whole type.
-- The type mark follows the given: policy/src/markings.ts (liveSourcesByType) sums up the sources of every non-tombstone object with each
-- reading and search check. objects_by_type doesn't have source_dataset_id, so DISTINCT read all living objects (416 ms with 1 million objects and
-- 2 sources); with this index and the jump scan the query touches a separate input by source (2.3 ms to the same extent).
-- Only additive: does not change given or contract. Volta: DROP INDEX ontologia.objects_live_sources; (the query remains correct, only slower).
CREATE INDEX IF NOT EXISTS objects_live_sources ON ontologia.objects (tenant_id, workspace_id, type_id, source_dataset_id) WHERE lifecycle <> 'tombstone';
