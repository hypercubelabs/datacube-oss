-- DAT-81: The Foundation only keeps the name of the owner's port. The current permission
-- is revalidated by the owner before any derived metadata leaves the search.
SET LOCAL ROLE fundacao_owner;

ALTER TABLE fundacao.search_index
  ADD COLUMN revalidate_check text;

ALTER TABLE fundacao.search_index FORCE ROW LEVEL SECURITY;
GRANT UPDATE (revalidate_check) ON fundacao.search_index TO datacube_app;
RESET ROLE;
