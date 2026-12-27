SET LOCAL ROLE transformacao_owner;
ALTER TABLE transformacao.notebook_outputs ADD COLUMN autolog_pending boolean NOT NULL DEFAULT false;
CREATE INDEX notebook_autolog_pending ON transformacao.notebook_outputs(tenant_id,workspace_id,execution_id,cell_id,attempt_id)
 WHERE autolog_pending;
GRANT UPDATE(autolog_pending) ON transformacao.notebook_outputs TO datacube_app;
GRANT USAGE ON SCHEMA transformacao TO datacube_system;
CREATE POLICY system_notebook_autolog ON transformacao.notebook_outputs FOR SELECT TO datacube_system USING(autolog_pending);
GRANT SELECT(tenant_id,autolog_pending) ON transformacao.notebook_outputs TO datacube_system;
CREATE FUNCTION transformacao.notebook_autolog_due_tenants() RETURNS TABLE(tenant_id text)
 LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,transformacao AS $$
  SELECT DISTINCT o.tenant_id::text FROM transformacao.notebook_outputs o WHERE o.autolog_pending
 $$;
REVOKE ALL ON FUNCTION transformacao.notebook_autolog_due_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transformacao.notebook_autolog_due_tenants() TO datacube_system;
RESET ROLE;
