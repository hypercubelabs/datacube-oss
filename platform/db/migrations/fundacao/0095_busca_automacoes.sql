-- DAT-248 (M7): automation is checked by the owner at the time of the search ('automation'), as the alert: who reads it through the API (owner) finds it.
ALTER TABLE fundacao.search_index DROP CONSTRAINT search_index_revalidate_check;
-- Without the old restriction (which required NULL in automation) and before taking over the role of the owner (search_index has FORCE RLS: as fundacao_owner without app.tenant_id UPDATE would see no line), the already indexed lines receive the conference.
UPDATE fundacao.search_index SET revalidate_check='automation' WHERE resource_kind='automation';
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.search_index ADD CONSTRAINT search_index_revalidate_check
  CHECK (
    (resource_kind IN ('dataset','query','app','folder','notebook','pipeline','file','tess_agent') AND revalidate_check='catalog-resource') OR
    (resource_kind IN ('catalog','schema') AND revalidate_check='catalog-namespace') OR
    (resource_kind='table' AND revalidate_check='catalog-table') OR
    (resource_kind='function' AND revalidate_check='catalog-function') OR
    (resource_kind='action' AND revalidate_check='action-definition') OR
    (resource_kind IN ('alert','job','volume','model','migration-project','hosted_app','automation') AND revalidate_check=resource_kind) OR
    (resource_kind='metric_view' AND revalidate_check='metric-view') OR
    (resource_kind NOT IN ('dataset','query','app','folder','notebook','pipeline','file','tess_agent','catalog','schema','table','function','action','alert','job','volume','metric_view','model','migration-project','hosted_app','automation') AND revalidate_check IS NULL)
  );
RESET ROLE;
