-- DAT-132. Additive. Automate on objects (automation and automation-run concepts): the immutable definition by revision is in automate_automations; the set of objects
-- that already satisfied the condition (for "entered" and "modified") in automate_members; each execution, with the key of the event that fired it, in automate_runs. The key to the
-- event is unique by automation: the same event never generates two executions or two proposals.
SET LOCAL ROLE acoes_owner;
CREATE TABLE acoes.automate_automations (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  automation_id fundacao.identifier NOT NULL,
  owner_subject_id fundacao.identifier NOT NULL,
  owner_kind text NOT NULL CHECK (owner_kind IN ('human','service')),
  owner_purpose text NOT NULL,
  spec jsonb NOT NULL CHECK (jsonb_typeof(spec)='object'),
  state text NOT NULL CHECK (state IN ('enabled','paused')),
  status text CHECK (status IS NULL OR status IN ('ok','triggered','error')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  next_at timestamptz NOT NULL,
  last_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, automation_id)
);
CREATE TABLE acoes.automate_members (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  automation_id fundacao.identifier NOT NULL,
  object_id fundacao.identifier NOT NULL,
  last_revision integer NOT NULL CHECK (last_revision > 0),
  PRIMARY KEY (tenant_id, workspace_id, automation_id, object_id),
  FOREIGN KEY (tenant_id, workspace_id, automation_id) REFERENCES acoes.automate_automations(tenant_id, workspace_id, automation_id)
);
CREATE TABLE acoes.automate_runs (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  automation_id fundacao.identifier NOT NULL,
  run_id fundacao.identifier NOT NULL,
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 300),
  scheduled_at timestamptz NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  trigger jsonb NOT NULL CHECK (jsonb_typeof(trigger)='object'),
  status text NOT NULL CHECK (status IN ('running','succeeded','partial','failed','skipped')),
  error_code text,
  effects jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(effects)='array'),
  pending jsonb CHECK (pending IS NULL OR jsonb_typeof(pending)='object'),
  PRIMARY KEY (tenant_id, workspace_id, run_id),
  UNIQUE (tenant_id, workspace_id, automation_id, event_key),
  FOREIGN KEY (tenant_id, workspace_id, automation_id) REFERENCES acoes.automate_automations(tenant_id, workspace_id, automation_id)
);
CREATE INDEX automate_runs_by_automation ON acoes.automate_runs (tenant_id, workspace_id, automation_id, started_at DESC, run_id DESC);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['automate_automations','automate_members','automate_runs'] LOOP
    EXECUTE format('ALTER TABLE acoes.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE acoes.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON acoes.%I USING (tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK (tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE (state, status, revision, next_at, last_run_at) ON acoes.automate_automations TO datacube_app;
GRANT SELECT, INSERT, UPDATE (last_revision), DELETE ON acoes.automate_members TO datacube_app;
GRANT SELECT, INSERT, UPDATE (finished_at, status, error_code, effects, pending) ON acoes.automate_runs TO datacube_app;
-- Global agenda discovery (such as alerts): Only tenant, status and maturity; definitions, owners and results are not exposed.
CREATE POLICY system_scan ON acoes.automate_automations FOR SELECT TO datacube_system USING (true);
CREATE POLICY system_scan ON acoes.automate_runs FOR SELECT TO datacube_system USING (true);
GRANT SELECT (tenant_id, state, next_at) ON acoes.automate_automations TO datacube_system;
GRANT SELECT (tenant_id, status) ON acoes.automate_runs TO datacube_system;
RESET ROLE;
