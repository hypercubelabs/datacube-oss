-- DAT-100. Minimum discovery for the scheduler: only deleted root references and ledger, never names or content.
SET LOCAL ROLE fundacao_owner;
CREATE INDEX assets_trash_retention ON fundacao.assets (deleted_at, tenant_id) WHERE deleted_at IS NOT NULL AND trash_root_id=asset_id;
CREATE POLICY system_trash_scan ON fundacao.assets FOR SELECT TO datacube_system
  USING (deleted_at IS NOT NULL AND trash_root_id=asset_id);
GRANT SELECT (tenant_id,workspace_id,asset_id,kind,deleted_at,trash_root_id) ON fundacao.assets TO datacube_system;
CREATE POLICY system_trash_scan ON fundacao.deletion_ledger FOR SELECT TO datacube_system USING (true);
GRANT SELECT (tenant_id,workspace_id,resource_kind,resource_id) ON fundacao.deletion_ledger TO datacube_system;
CREATE FUNCTION fundacao.expired_trash_tenants(at_time timestamptz) RETURNS TABLE (tenant_id text)
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,fundacao AS $$
    SELECT DISTINCT a.tenant_id::text FROM fundacao.assets a
      WHERE a.deleted_at<=at_time-interval '30 days' AND a.trash_root_id=a.asset_id
        AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger d WHERE d.tenant_id=a.tenant_id AND d.workspace_id=a.workspace_id AND d.resource_kind=a.kind AND d.resource_id=a.asset_id)
  $$;
REVOKE ALL ON FUNCTION fundacao.expired_trash_tenants(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fundacao.expired_trash_tenants(timestamptz) TO datacube_system;
RESET ROLE;
