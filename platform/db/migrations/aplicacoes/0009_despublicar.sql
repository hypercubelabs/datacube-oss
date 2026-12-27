-- DAT-276 (DSH-17): Unpublish do dashboard ("Remove the published version and track the draft").
-- The published version goes away for those who read (the published route answers 404 and release goes back to null); the draft and
-- immutable history of application_versions stay as they are. Posting again wipes the brand and creates the next version.
-- Existing lines continue to be published (collumn null): nothing changes to what is already in the air.
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.applications ADD COLUMN unpublished_at timestamptz;
GRANT UPDATE (unpublished_at) ON aplicacoes.applications TO datacube_app;
RESET ROLE;
