SET LOCAL ROLE acoes_owner;
CREATE TABLE acoes.action_lifecycle (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,action_id fundacao.identifier NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),archived_at timestamptz,archived_by fundacao.identifier,
 PRIMARY KEY(tenant_id,workspace_id,action_id),CHECK((archived_at IS NULL)=(archived_by IS NULL))
);
ALTER TABLE acoes.action_lifecycle ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.action_lifecycle FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.action_lifecycle USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON acoes.action_lifecycle TO datacube_app;
GRANT UPDATE(revision,archived_at,archived_by) ON acoes.action_lifecycle TO datacube_app;
RESET ROLE;
