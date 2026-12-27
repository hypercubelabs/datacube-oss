-- DAT-321: Run as of an alert starts to save QUEM chose it (run_as_author). At each evaluation the server rechecks if this author can still assign
-- this Run as (workspace administrator to another person; "use" in the service account), as Jobs does. Who edits the consultation, the condition,
-- the parameters or compute of an alert with Run as of another identity becomes the author (and needs to be able to assign it).
-- The previous history does not confirm who authorized a Run explicit. These alerts require confirmation before executing.
SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.automations ADD COLUMN run_as_author jsonb CHECK (run_as_author IS NULL OR jsonb_typeof(run_as_author) = 'object');
GRANT UPDATE (run_as_author) ON acoes.automations TO datacube_app;
RESET ROLE;
