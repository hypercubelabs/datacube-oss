SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.proposals ADD COLUMN archived_at timestamptz;
ALTER TABLE acoes.proposals ADD COLUMN archived_by fundacao.identifier;
ALTER TABLE acoes.proposals ADD COLUMN archive_revision integer NOT NULL DEFAULT 1 CHECK(archive_revision>0);
ALTER TABLE acoes.proposals ADD CONSTRAINT proposal_archive_actor CHECK((archived_at IS NULL)=(archived_by IS NULL));
GRANT UPDATE(archived_at,archived_by,archive_revision) ON acoes.proposals TO datacube_app;
RESET ROLE;
