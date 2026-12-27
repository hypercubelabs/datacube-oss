-- ontologia/0024: Reindex the objects that were already in the search index (fundacao/0065 created search_fields) by itself. No manual step: whoever updates
-- the installation receives the searchable text of all living objects in this migration. The rule is the same as `searchFields` in
-- platform/ontology/src/search.ts: text properties (column.type string) of the current version of the type, non-empty text value, only the first 1000
-- letters of each; without any, the column is null. The value comes from ontologia.objects.properties, which already keeps the user edition above the table.
-- The index line does not change revision (the object did not change); the next writer's writing records the same thing.
UPDATE fundacao.search_index i
   SET search_fields = f.fields
  FROM (
    SELECT o.tenant_id, o.workspace_id, o.object_id,
           (SELECT jsonb_object_agg(p.name, left(o.properties -> p.name ->> 'value', 1000))
              FROM (SELECT DISTINCT property -> 'column' ->> 'name' AS name
                      FROM jsonb_array_elements(head.definition -> 'properties') AS property
                     WHERE property -> 'column' ->> 'type' = 'string') AS p
             WHERE o.properties -> p.name ->> 'type' = 'string' AND o.properties -> p.name ->> 'value' <> '') AS fields
      FROM ontologia.objects o
      CROSS JOIN LATERAL (
        SELECT v.definition FROM ontologia.object_type_versions v
         WHERE v.tenant_id = o.tenant_id AND v.workspace_id = o.workspace_id AND v.type_id = o.type_id
         ORDER BY v.version_no DESC LIMIT 1) AS head
     WHERE o.lifecycle <> 'tombstone') AS f
 WHERE i.tenant_id = f.tenant_id AND i.workspace_id = f.workspace_id AND i.resource_kind = 'object' AND i.resource_id = f.object_id
   AND i.search_fields IS DISTINCT FROM f.fields;
