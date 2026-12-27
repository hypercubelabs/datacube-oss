-- DAT-102b: parity of governance. Only ALTER and new table (FORCE RLS), without recreating anything.
SET LOCAL ROLE dados_owner;
-- Type of the named object: Direct filter and mask are not valid in view (422); the catalog today only creates 'table'.
ALTER TABLE dados.table_names ADD COLUMN table_type text NOT NULL DEFAULT 'table' CHECK(table_type IN('table','view'));
-- Group within group: who is a member of the child group is a member of the parent group in is_account_group_member().
CREATE TABLE dados.group_nesting (
  tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,
  parent_group fundacao.identifier NOT NULL,child_group fundacao.identifier NOT NULL,
  created_by fundacao.identifier NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(tenant_id,workspace_id,parent_group,child_group),CHECK(parent_group<>child_group)
);
ALTER TABLE dados.group_nesting ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.group_nesting FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.group_nesting TO datacube_app,dados_owner
  USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,DELETE ON dados.group_nesting TO datacube_app;
RESET ROLE;
