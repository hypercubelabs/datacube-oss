-- DAT-102b: catalog functions enter the global search, revalidated by the owner (heritance of schema and catalog, owner and administrator).
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.search_index DROP CONSTRAINT search_index_revalidate_check;
UPDATE fundacao.search_index SET revalidate_check='catalog-function' WHERE resource_kind='function';
ALTER TABLE fundacao.search_index ADD CONSTRAINT search_index_revalidate_check
  CHECK (
    (resource_kind IN ('dataset','query','app','folder','notebook','pipeline','file','tess_agent') AND revalidate_check='catalog-resource') OR
    (resource_kind IN ('catalog','schema') AND revalidate_check='catalog-namespace') OR
    (resource_kind='table' AND revalidate_check='catalog-table') OR
    (resource_kind='function' AND revalidate_check='catalog-function') OR
    (resource_kind='action' AND revalidate_check='action-definition') OR
    (resource_kind IN ('alert','job','volume') AND revalidate_check=resource_kind) OR
    (resource_kind NOT IN ('dataset','query','app','folder','notebook','pipeline','file','tess_agent','catalog','schema','table','function','action','alert','job','volume') AND revalidate_check IS NULL)
  );
RESET ROLE;
