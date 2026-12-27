-- DAT-126. Additive. (1) acoes.proposals guard executions of Function that calculated the rules of the proposal (concept action-proposal);
-- (2) acoes.action_effects guard the receipt of each external effect fired after Approv (action-effect-receipt concept). Sending itself
-- continues in the notification gateway tables: here only the links, without secret, URL, recipient or body remain.
ALTER TABLE acoes.proposals ADD COLUMN function_runs jsonb CHECK (function_runs IS NULL OR jsonb_typeof(function_runs)='object');

SET LOCAL ROLE acoes_owner;
CREATE TABLE acoes.action_effects (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  effect_id fundacao.identifier NOT NULL,
  invocation_id fundacao.identifier NOT NULL,
  idx integer NOT NULL CHECK (idx BETWEEN 0 AND 4),
  kind text NOT NULL CHECK (kind IN ('notification')),
  destination_id fundacao.identifier NOT NULL,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  deliveries jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(deliveries)='array' AND jsonb_array_length(deliveries) <= 1000),
  queue_error text CHECK (queue_error IS NULL OR queue_error IN ('destination_unavailable','not_allowed','rate_limited','unavailable')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, effect_id),
  UNIQUE (tenant_id, workspace_id, invocation_id, idx),
  FOREIGN KEY (tenant_id, workspace_id, invocation_id) REFERENCES acoes.invocations(tenant_id, workspace_id, invocation_id)
);
ALTER TABLE acoes.action_effects ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.action_effects FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.action_effects USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT, INSERT, UPDATE (deliveries, queue_error, updated_at) ON acoes.action_effects TO datacube_app;
RESET ROLE;
