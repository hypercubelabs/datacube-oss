-- DAT-279 (CMP-06) and DAT-271 (SHL-08), E6-25: Apps hosted for real, like Databricks Apps.
-- hosted_apps is the registration (name that does not change, identity of own service, requested state and state of the computer that the dispatcher observes).
-- hosted_app_deployments guard the code of each deployment (immutable up to 4 MiB) with command and env of app.yaml already checked.
-- hosted_app_logs save the last lines of the output process of the app and the events of runtime (dispatcher erases the old ones).
-- The app container runs on the dispatcher, without network; nothing here save cookie, token or secret from who uses the app.
SET LOCAL ROLE aplicacoes_owner;

CREATE TABLE aplicacoes.hosted_apps (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  app_id uuid NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9-]*[a-z0-9]$' AND length(name) BETWEEN 2 AND 30),
  description text CHECK (description IS NULL OR length(description) <= 1000),
  -- Service identity of the app (membership subject_kind = service), created along with the app and deleted when deleting.
  service_principal_id fundacao.identifier NOT NULL,
  -- What the manager asked for (Start/Deploy calls, Stop hangs up) and what the dispatcher observed from the container.
  desired_state text NOT NULL DEFAULT 'stopped' CHECK (desired_state IN ('running', 'stopped')),
  compute_state text NOT NULL DEFAULT 'STOPPED' CHECK (compute_state IN ('ACTIVE', 'STARTING', 'STOPPING', 'STOPPED', 'ERROR')),
  compute_message text CHECK (compute_message IS NULL OR length(compute_message) <= 2000),
  -- Deployment that container serves now and the last request (when different, exchange is ongoing).
  active_deployment_id uuid,
  target_deployment_id uuid,
  -- Generation of the request: each Start, Stop or Deploy sum 1; the dispatcher only records the observed state of the generation that you know.
  generation integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  created_by fundacao.identifier NOT NULL,
  created_by_kind text NOT NULL CHECK (created_by_kind IN ('human', 'service')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (tenant_id, workspace_id, app_id),
  UNIQUE (tenant_id, workspace_id, name)
);

CREATE TABLE aplicacoes.hosted_app_deployments (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  app_id uuid NOT NULL,
  deployment_id uuid NOT NULL,
  source_kind text NOT NULL CHECK (source_kind IN ('template', 'files')),
  template text CHECK (template IS NULL OR template ~ '^[a-z0-9-]{1,80}$'),
  -- [{path, content (base64)}]: the app code, as it was sent. Only the dispatcher and who manages the app read it.
  files jsonb NOT NULL CHECK (jsonb_typeof(files) = 'array' AND jsonb_array_length(files) BETWEEN 1 AND 200),
  source_bytes integer NOT NULL CHECK (source_bytes BETWEEN 0 AND 4194304),
  source_digest text NOT NULL CHECK (source_digest ~ '^sha256:[a-f0-9]{64}$'),
  runtime text NOT NULL CHECK (runtime IN ('python', 'node')),
  command jsonb NOT NULL CHECK (jsonb_typeof(command) = 'array' AND jsonb_array_length(command) BETWEEN 1 AND 32),
  env jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(env) = 'object'),
  state text NOT NULL DEFAULT 'IN_PROGRESS' CHECK (state IN ('IN_PROGRESS', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
  message text CHECK (message IS NULL OR length(message) <= 2000),
  created_by fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, app_id, deployment_id),
  FOREIGN KEY (tenant_id, workspace_id, app_id) REFERENCES aplicacoes.hosted_apps (tenant_id, workspace_id, app_id) ON DELETE CASCADE
);
CREATE INDEX hosted_app_deployments_recent ON aplicacoes.hosted_app_deployments (tenant_id, workspace_id, app_id, created_at DESC);

CREATE TABLE aplicacoes.hosted_app_logs (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  app_id uuid NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  deployment_id uuid,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  stream text NOT NULL CHECK (stream IN ('stdout', 'stderr', 'system')),
  line text NOT NULL CHECK (length(line) <= 4000),
  PRIMARY KEY (tenant_id, workspace_id, app_id, seq),
  FOREIGN KEY (tenant_id, workspace_id, app_id) REFERENCES aplicacoes.hosted_apps (tenant_id, workspace_id, app_id) ON DELETE CASCADE
);

ALTER TABLE aplicacoes.hosted_apps ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.hosted_apps FORCE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.hosted_app_deployments ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.hosted_app_deployments FORCE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.hosted_app_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.hosted_app_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes.hosted_apps USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY tenant_isolation ON aplicacoes.hosted_app_deployments USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
CREATE POLICY tenant_isolation ON aplicacoes.hosted_app_logs USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON aplicacoes.hosted_apps, aplicacoes.hosted_app_deployments, aplicacoes.hosted_app_logs TO datacube_app;

-- Dispatcher finds which tenants there are app to turn on, off or watch with the system role (such as the run schedule in fundacao/0006):
-- only the tenant and the two states, never name, code, env or identity. Everything else happens in the tenant transaction, with RLS.
GRANT USAGE ON SCHEMA aplicacoes TO datacube_system;
CREATE POLICY system_scan ON aplicacoes.hosted_apps FOR SELECT TO datacube_system USING (true);
GRANT SELECT (tenant_id, desired_state, compute_state) ON aplicacoes.hosted_apps TO datacube_system;

RESET ROLE;

-- Reapplying the ledger deletion after restoring a backup also removes code and logs.
CREATE FUNCTION aplicacoes.hosted_app_from_ledger() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.resource_kind='hosted_app' AND NEW.resource_id ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' THEN
    DELETE FROM aplicacoes.hosted_apps WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND app_id=NEW.resource_id::uuid;
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION aplicacoes.hosted_app_from_ledger() OWNER TO aplicacoes_owner;
REVOKE ALL ON FUNCTION aplicacoes.hosted_app_from_ledger() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION aplicacoes.hosted_app_from_ledger() TO datacube_app;
CREATE TRIGGER hosted_app_ledger BEFORE INSERT ON fundacao.deletion_ledger FOR EACH ROW EXECUTE FUNCTION aplicacoes.hosted_app_from_ledger();
