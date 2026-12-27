-- DAT-62: Global agenda discovery; execution continues under RLS of the tenant.
SET LOCAL ROLE acoes_owner;
GRANT USAGE ON SCHEMA acoes TO datacube_system;
CREATE POLICY system_scan ON acoes.automations FOR SELECT TO datacube_system USING (true);
CREATE POLICY system_scan ON acoes.alert_history FOR SELECT TO datacube_system USING (true);
GRANT SELECT (tenant_id, state, next_at) ON acoes.automations TO datacube_system;
-- History uses status, not state; no definition, value or identity is exposed.
GRANT SELECT (tenant_id, status) ON acoes.alert_history TO datacube_system;
RESET ROLE;
