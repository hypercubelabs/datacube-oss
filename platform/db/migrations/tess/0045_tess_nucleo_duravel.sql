-- DAT-173 T1: durable core of Tess. Invocation is now queued, executed by a worker with leaase and fencing (attempt), with resumption
-- point per step, real cancellation and event trail. Additive: no existing column changes sense.
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.agent_invocations DROP CONSTRAINT agent_invocations_state_check;
ALTER TABLE tess.agent_invocations ADD CONSTRAINT agent_invocations_state_check CHECK (state IN ('queued','running','awaiting_approval','cancel_requested','effect_uncertain','succeeded','failed','cancelled'));
-- attempt only grows (is fencing); version is the CAS of all transition; main allows the worker to reassemble identity without the request token.
ALTER TABLE tess.agent_invocations
  ADD COLUMN attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  ADD COLUMN lease_owner text,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN version bigint NOT NULL DEFAULT 0,
  ADD COLUMN current_step integer NOT NULL DEFAULT 0 CHECK (current_step >= 0),
  ADD COLUMN queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN started_at timestamptz,
  ADD COLUMN finished_at timestamptz,
  ADD COLUMN error jsonb CHECK (error IS NULL OR jsonb_typeof(error)='object'),
  ADD COLUMN principal jsonb CHECK (principal IS NULL OR jsonb_typeof(principal)='object'),
  ADD COLUMN meta jsonb CHECK (meta IS NULL OR jsonb_typeof(meta)='object');
GRANT UPDATE (attempt,lease_owner,lease_until,version,current_step,queued_at,started_at,finished_at,error) ON tess.agent_invocations TO datacube_app;
-- A conversation has at most an active invocation, including lined, cancelling or with uncertain effect.
DROP INDEX tess.tess_conversation_running;
CREATE UNIQUE INDEX tess_conversation_running ON tess.agent_invocations (tenant_id,workspace_id,conversation_id) WHERE state IN ('queued','running','awaiting_approval','cancel_requested','effect_uncertain');
CREATE INDEX tess_invocation_claim ON tess.agent_invocations (tenant_id,queued_at) WHERE state IN ('queued','running','cancel_requested');

-- Event track: only INSERT and SELECT. Payload loads minimum references (ids, index, tool, code), never content.
CREATE TABLE tess.invocation_events (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, invocation_id fundacao.identifier NOT NULL,
  seq bigint NOT NULL CHECK (seq > 0),
  kind text NOT NULL CHECK (kind IN ('queued','started','step_started','step_completed','model_completed','awaiting_approval','approved','rejected','cancel_requested','cancelled','effect_uncertain','succeeded','failed','lease_expired')),
  attempt integer NOT NULL CHECK (attempt >= 0),
  payload jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(payload)='object' AND pg_column_size(payload) < 2048),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, invocation_id, seq),
  FOREIGN KEY (tenant_id, workspace_id, invocation_id) REFERENCES tess.agent_invocations ON DELETE CASCADE
);
ALTER TABLE tess.invocation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.invocation_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.invocation_events USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT, INSERT ON tess.invocation_events TO datacube_app;

-- Work discovery between tenants: only returns tenant_id. The execution continues under the RLS of the tenant (even scanSemanticTenants drawing).
CREATE POLICY system_scan ON tess.agent_invocations FOR SELECT TO tess_owner USING (true);
CREATE FUNCTION tess.invocation_work_tenants() RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,tess AS $$
  SELECT DISTINCT tenant_id::text FROM tess.agent_invocations
   WHERE state='queued' OR (state IN ('running','cancel_requested') AND (lease_until IS NULL OR lease_until <= clock_timestamp())) ORDER BY 1
$$;
REVOKE ALL ON FUNCTION tess.invocation_work_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tess.invocation_work_tenants() TO datacube_app;
RESET ROLE;
