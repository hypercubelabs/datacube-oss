-- Dispatcher finds scopes with work without reading physical addresses with system login.
SET LOCAL ROLE dados_owner;
CREATE INDEX volume_cleanup_scope ON dados.volume_cleanup(tenant_id,workspace_id,volume_id);
CREATE POLICY system_cleanup_scopes ON dados.volume_cleanup FOR SELECT TO datacube_system USING (true);
GRANT SELECT (tenant_id,workspace_id,volume_id) ON dados.volume_cleanup TO datacube_system;
RESET ROLE;
