-- DAT-217: archived automations maintains definition, members and history.
SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.automate_automations ADD COLUMN archived_at timestamptz;
ALTER TABLE acoes.automate_automations ADD COLUMN archived_by text;
ALTER TABLE acoes.automate_automations ADD CONSTRAINT automate_archive_actor CHECK((archived_at IS NULL)=(archived_by IS NULL));
ALTER TABLE acoes.automate_automations ADD CONSTRAINT automate_archive_paused CHECK(archived_at IS NULL OR state='paused');
GRANT UPDATE(archived_at,archived_by) ON acoes.automate_automations TO datacube_app;
RESET ROLE;
