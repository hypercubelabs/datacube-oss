-- References are resolved at launch; do not freeze grants or credentials in env.
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.hosted_app_deployments ADD COLUMN env_refs jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(env_refs)='object');
-- No shell: the association must survive the exclusion of App/deployment/binding
-- to cancel the admitted work and only disappear after confirmed terminal status.
CREATE TABLE aplicacoes.hosted_app_resource_runs (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 request_id uuid NOT NULL,
 app_id uuid NOT NULL,
 deployment_id uuid NOT NULL,
 generation integer NOT NULL CHECK (generation>0),
 alias text NOT NULL CHECK (alias ~ '^[a-z][a-z0-9-]{0,62}$'),
 pool_id fundacao.identifier NOT NULL,
 subject_id fundacao.identifier NOT NULL,
 definition jsonb NOT NULL CHECK (jsonb_typeof(definition)='object'),
 run_id fundacao.identifier NOT NULL,
 spec_digest text NOT NULL CHECK (spec_digest ~ '^sha256:[a-f0-9]{64}$'),
 coordinator uuid NOT NULL,
 deadline timestamptz NOT NULL,
 heartbeat_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 cancel_requested boolean NOT NULL DEFAULT false,
 PRIMARY KEY (tenant_id,workspace_id,request_id),
 UNIQUE (tenant_id,workspace_id,run_id)
);
CREATE INDEX hosted_app_resource_runs_owner ON aplicacoes.hosted_app_resource_runs(tenant_id,workspace_id,app_id);
ALTER TABLE aplicacoes.hosted_app_resource_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.hosted_app_resource_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes.hosted_app_resource_runs USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE,DELETE ON aplicacoes.hosted_app_resource_runs TO datacube_app;
CREATE POLICY system_scan ON aplicacoes.hosted_app_resource_runs FOR SELECT TO datacube_system USING (true);
GRANT SELECT (tenant_id) ON aplicacoes.hosted_app_resource_runs TO datacube_system;
RESET ROLE;
