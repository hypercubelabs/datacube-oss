-- Destinations and queue of notifications: public configuration never contains endpoint,
-- password or token; these values are opaque references from the vault.
SET LOCAL ROLE acoes_owner;

CREATE TABLE acoes.notification_destinations (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  destination_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  type text NOT NULL CHECK (type IN ('email','slack','webhook')),
  secret_ref jsonb NOT NULL CHECK (jsonb_typeof(secret_ref)='object'),
  owner_subject_id fundacao.identifier NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, destination_id)
);
CREATE TABLE acoes.notification_deliveries (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  delivery_id fundacao.identifier NOT NULL,
  destination_id fundacao.identifier NOT NULL,
  source jsonb NOT NULL CHECK (jsonb_typeof(source)='object'),
  created_by fundacao.identifier NOT NULL,
  created_kind text NOT NULL CHECK (created_kind IN ('human','service')),
  purpose text NOT NULL,
  state text NOT NULL CHECK (state IN ('queued','sending','delivered','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  claim_token text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, delivery_id),
  FOREIGN KEY (tenant_id, workspace_id, destination_id) REFERENCES acoes.notification_destinations(tenant_id,workspace_id,destination_id)
);
CREATE INDEX notification_deliveries_due ON acoes.notification_deliveries(tenant_id, workspace_id, state, next_at);
CREATE TABLE acoes.notification_attempts (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  attempt_id fundacao.identifier NOT NULL,
  delivery_id fundacao.identifier NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no > 0),
  state text NOT NULL CHECK (state IN ('sending','delivered','failed','interrupted')),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  error_code text,
  PRIMARY KEY (tenant_id, workspace_id, attempt_id),
  UNIQUE (tenant_id, workspace_id, delivery_id, attempt_no),
  FOREIGN KEY (tenant_id, workspace_id, delivery_id) REFERENCES acoes.notification_deliveries(tenant_id,workspace_id,delivery_id)
);

ALTER TABLE acoes.notification_destinations ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.notification_destinations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.notification_destinations USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE acoes.notification_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.notification_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.notification_deliveries USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE acoes.notification_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.notification_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.notification_attempts USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT, INSERT, UPDATE (name, secret_ref, revision, updated_at, deleted_at) ON acoes.notification_destinations TO datacube_app;
GRANT SELECT, INSERT, UPDATE (state, attempts, next_at, lease_until, claim_token, updated_at) ON acoes.notification_deliveries TO datacube_app;
GRANT SELECT, INSERT, UPDATE (state, finished_at, error_code) ON acoes.notification_attempts TO datacube_app;
GRANT USAGE ON SCHEMA acoes TO datacube_system;
CREATE POLICY system_scan ON acoes.notification_deliveries FOR SELECT TO datacube_system USING (true);
GRANT SELECT (tenant_id,state,next_at,lease_until) ON acoes.notification_deliveries TO datacube_system;
RESET ROLE;
