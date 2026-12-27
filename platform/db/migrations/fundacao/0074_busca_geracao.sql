-- Generation of the search index by tenant (DAT-248, round 3). The API, when rising after the installation update, compares with code
-- generation (api/src/search-rebuild.ts) and rebuilds the index once it is behind: interfaces, automations and types that have become
-- indexed appear in the search without manual step of search-rebuild. Additive: new table, empty (generation 0 = never rebuilt).
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.search_index_generations (
  tenant_id  fundacao.identifier PRIMARY KEY,
  generation integer NOT NULL CHECK (generation >= 0),
  rebuilt_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE fundacao.search_index_generations ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.search_index_generations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.search_index_generations USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON fundacao.search_index_generations TO datacube_app;
RESET ROLE;
