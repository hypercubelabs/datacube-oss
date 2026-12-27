SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.assets ADD COLUMN description text CHECK(length(description)<=10000), ADD COLUMN created_by fundacao.identifier;
GRANT UPDATE(description) ON fundacao.assets TO datacube_app;
ALTER TABLE fundacao.assets FORCE ROW LEVEL SECURITY;
RESET ROLE;
