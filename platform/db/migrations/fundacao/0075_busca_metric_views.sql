-- DAT-248 (GOV-01): metric views enter the global search. The owner port ('metric-view') checks, at the time of the search, the metric view rule and
-- the reading of the source tables, such as GET. Additive: Only the closed list of revalidators wins the new type; no existing item changes.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.search_index DROP CONSTRAINT search_index_revalidate_check;
ALTER TABLE fundacao.search_index ADD CONSTRAINT search_index_revalidate_check
  CHECK (
    (resource_kind IN ('dataset','query','app','folder','notebook','pipeline','file','tess_agent') AND revalidate_check='catalog-resource') OR
    (resource_kind IN ('catalog','schema') AND revalidate_check='catalog-namespace') OR
    (resource_kind='table' AND revalidate_check='catalog-table') OR
    (resource_kind='function' AND revalidate_check='catalog-function') OR
    (resource_kind='action' AND revalidate_check='action-definition') OR
    (resource_kind IN ('alert','job','volume') AND revalidate_check=resource_kind) OR
    (resource_kind='metric_view' AND revalidate_check='metric-view') OR
    (resource_kind NOT IN ('dataset','query','app','folder','notebook','pipeline','file','tess_agent','catalog','schema','table','function','action','alert','job','volume','metric_view') AND revalidate_check IS NULL)
  );
RESET ROLE;
