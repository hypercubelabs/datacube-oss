SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.visual_preparation_runs ADD COLUMN archived_at timestamptz;
ALTER TABLE transformacao.visual_preparation_runs ADD COLUMN archived_by fundacao.identifier;
ALTER TABLE transformacao.visual_preparation_runs ADD COLUMN history_revision integer NOT NULL DEFAULT 1 CHECK(history_revision>0);
ALTER TABLE transformacao.visual_preparation_runs ADD CONSTRAINT visual_prep_history_actor CHECK((archived_at IS NULL)=(archived_by IS NULL));
GRANT UPDATE(archived_at,archived_by,history_revision) ON transformacao.visual_preparation_runs TO datacube_app;
RESET ROLE;
