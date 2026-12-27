SET LOCAL ROLE dados_owner;
ALTER TABLE dados.connectors ADD COLUMN archived_at timestamptz;
ALTER TABLE dados.connectors ADD COLUMN archived_by fundacao.identifier;
ALTER TABLE dados.connectors ADD CONSTRAINT connector_archive_actor CHECK((archived_at IS NULL)=(archived_by IS NULL));
GRANT UPDATE(archived_at,archived_by) ON dados.connectors TO datacube_app;
RESET ROLE;
