-- DAT-81: the port is not a free data. Without this list, revalidate_check
-- could skip SQL rules of any resource.
SET LOCAL ROLE fundacao_owner;

UPDATE fundacao.search_index
   SET revalidate_check = CASE resource_kind
     WHEN 'dataset' THEN 'catalog-resource'
     WHEN 'query' THEN 'catalog-resource'
     WHEN 'app' THEN 'catalog-resource'
     WHEN 'folder' THEN 'catalog-resource'
     WHEN 'notebook' THEN 'catalog-resource'
     WHEN 'pipeline' THEN 'catalog-resource'
     WHEN 'catalog' THEN 'catalog-namespace'
     WHEN 'schema' THEN 'catalog-namespace'
     WHEN 'table' THEN 'catalog-table'
     WHEN 'action' THEN 'action-definition'
     WHEN 'alert' THEN 'alert'
     WHEN 'job' THEN 'job'
     WHEN 'volume' THEN 'volume'
     ELSE NULL
   END
 WHERE revalidate_check IS NULL;

ALTER TABLE fundacao.search_index ADD CONSTRAINT search_index_revalidate_check
  CHECK (
    (resource_kind IN ('dataset','query','app','folder','notebook','pipeline') AND revalidate_check='catalog-resource') OR
    (resource_kind IN ('catalog','schema') AND revalidate_check='catalog-namespace') OR
    (resource_kind='table' AND revalidate_check='catalog-table') OR
    (resource_kind='action' AND revalidate_check='action-definition') OR
    (resource_kind IN ('alert','job','volume') AND revalidate_check=resource_kind) OR
    (resource_kind NOT IN ('dataset','query','app','folder','notebook','pipeline','catalog','schema','table','action','alert','job','volume') AND revalidate_check IS NULL)
  );

ALTER TABLE fundacao.search_index FORCE ROW LEVEL SECURITY;
RESET ROLE;
