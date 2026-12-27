-- ontologia/0030 (DAT-362): Partial index to list the living objects of a type in the order of id.
-- The Object Explorer list pages by object_id. The primary key goes through the objects of other types and the already deleted ones (the key exchange leaves
-- all the old ones as tombstone), and the query read hundreds of thousands of lines per page of 50. With 780 thousand objects: from 0,5 to 0,8 s to 0,05 to 0,08 s.
-- Only additive: does not change given or contract. Creating takes about 3 s in this measure. Volta: DROP INDEX ontologia.objects_live_order; (the query remains correct, only slower).
CREATE INDEX IF NOT EXISTS objects_live_order ON ontologia.objects (tenant_id, workspace_id, type_id, object_id) WHERE lifecycle <> 'tombstone';
