SET LOCAL ROLE fundacao_owner;
GRANT UPDATE(workspace_role) ON fundacao.assets TO datacube_app;
ALTER TABLE fundacao.assets FORCE ROW LEVEL SECURITY;
RESET ROLE;
