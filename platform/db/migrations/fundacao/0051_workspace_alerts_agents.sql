SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.assets DROP CONSTRAINT assets_kind_check;
ALTER TABLE fundacao.assets ADD CONSTRAINT assets_kind_check CHECK (kind IN ('folder','dataset','pipeline','query','notebook','app','ontology','agent','action','file','alert','tess_agent'));
ALTER TABLE fundacao.search_index DROP CONSTRAINT search_index_revalidate_check;
ALTER TABLE fundacao.search_index ADD CONSTRAINT search_index_revalidate_check
  CHECK (
    (resource_kind IN ('dataset','query','app','folder','notebook','pipeline','file','tess_agent') AND revalidate_check='catalog-resource') OR
    (resource_kind IN ('catalog','schema') AND revalidate_check='catalog-namespace') OR
    (resource_kind='table' AND revalidate_check='catalog-table') OR
    (resource_kind='action' AND revalidate_check='action-definition') OR
    (resource_kind IN ('alert','job','volume') AND revalidate_check=resource_kind) OR
    (resource_kind NOT IN ('dataset','query','app','folder','notebook','pipeline','file','tess_agent','catalog','schema','table','action','alert','job','volume') AND revalidate_check IS NULL)
  );

ALTER TABLE fundacao.assets FORCE ROW LEVEL SECURITY;
RESET ROLE;
