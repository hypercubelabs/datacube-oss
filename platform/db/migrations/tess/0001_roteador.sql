-- tess/0001: providers, models, routing policies and model invocations (DAT-43, A10).
-- Own schema and own owner (tess_owner: NOLOGIN, without BYPASSRLS), as ADR-20 commands. Every table has ENABLE
-- + FORCE ROW LEVEL SECURITY and policy by app.tenant_id. Each table is the canonical_storage of a group concept:
--   tess.providers concept provider Provider (one line by REVIEW; immutable: application only makes INSERT and SELECT)
--   tess.models concept model-catalog Model (one line by VERSION; immutable)
--   tess.routing_policies concept model-routing RoutingPolicy (one line per VERSION; immutable; the current one is the largest
--   version) tess.invocations concept model-invocation ModelInvocation (the application updates only state, attempts, use and response)
-- The provider key never lives here: the guard provider only SecretRef (provider/id/revision) of fundacao.secrets, and the database
-- refuses credential with any other field and endpoint with user, password, query or fragment. `automatic` mode, decision makers and
-- `decider` have no column: while Jev, OpenAI Decisions and the auto are off, the saved policy cannot say that
-- they are on (CHECK `mode` is the switch; turning on the automatic is a migration and an explicit decision).
-- This migration runs like the migrating role (superuser), such as fundacao/0001.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tess_owner') THEN
    CREATE ROLE tess_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
ALTER ROLE tess_owner NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

CREATE SCHEMA tess AUTHORIZATION tess_owner;
-- The Schema Tess owner uses the fundacao.identifier domain (only USAGE in schema; no Foundation table).
GRANT USAGE ON SCHEMA fundacao TO tess_owner;

SET LOCAL ROLE tess_owner;

REVOKE ALL ON SCHEMA tess FROM PUBLIC;
GRANT USAGE ON SCHEMA tess TO datacube_app;

-- The current revision is the most numerous; creating the next one is a compare-and-swap (the primary key refuses two revisions
-- with the same number). `allowed = false` is the revocation: the next decision no longer chooses any model of that provider.
CREATE TABLE tess.providers (
  tenant_id    fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  provider_id  fundacao.identifier NOT NULL,
  revision     integer NOT NULL CHECK (revision > 0),
  kind         text NOT NULL CHECK (kind IN ('hosted', 'local')),
  -- Only http(s)://host[:port][/path]: no user and password, query or fragment (the key cannot go hidden in the URL).
  endpoint     text NOT NULL CHECK (length(endpoint) <= 2048 AND endpoint ~ '^https?://[^/?#@[:space:]]+(/[^?#[:space:]]*)?$'),
  -- SecretRef from the local vault; nothing but the three fields of reference.
  credential   jsonb CHECK (credential IS NULL OR (
                 jsonb_typeof(credential) = 'object' AND credential ? 'provider' AND credential ? 'id' AND credential ? 'revision'
                 AND credential - 'provider' - 'id' - 'revision' = '{}'::jsonb)),
  regions      jsonb NOT NULL CHECK (jsonb_typeof(regions) = 'array' AND jsonb_array_length(regions) BETWEEN 1 AND 50),
  retention    text NOT NULL CHECK (retention IN ('none', 'provider_policy')),
  allowed      boolean NOT NULL,
  created_by   fundacao.identifier NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, provider_id, revision)
);

-- Model version. `provider` is the provider resource reference (the router checks the current provider at the time of choice).
CREATE TABLE tess.models (
  tenant_id         fundacao.identifier NOT NULL,
  workspace_id      fundacao.identifier NOT NULL,
  model_id          fundacao.identifier NOT NULL,
  version           integer NOT NULL CHECK (version > 0),
  provider          jsonb NOT NULL CHECK (jsonb_typeof(provider) = 'object'),
  provider_id       fundacao.identifier NOT NULL,
  provider_model_id text NOT NULL CHECK (provider_model_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:/@+-]{0,255}$'),
  provider_revision text CHECK (provider_revision IS NULL OR provider_revision ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'),
  reproducibility   text NOT NULL CHECK (reproducibility IN ('pinned', 'provider_unversioned')),
  capabilities      jsonb NOT NULL CHECK (jsonb_typeof(capabilities) = 'array' AND jsonb_array_length(capabilities) BETWEEN 1 AND 5),
  context_tokens    integer NOT NULL CHECK (context_tokens BETWEEN 1 AND 10000000),
  price             jsonb NOT NULL CHECK (jsonb_typeof(price) = 'object'),
  allowed           boolean NOT NULL,
  created_by        fundacao.identifier NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, model_id, version),
  -- Fixed said model without the provider version is not reproducible (the contract says the same).
  CONSTRAINT models_pinned_has_revision CHECK (reproducibility <> 'pinned' OR provider_revision IS NOT NULL)
);
CREATE INDEX models_by_provider ON tess.models (tenant_id, workspace_id, provider_id);

-- Routing policy version. The rule table is the `rules` column (model fixed by order type), versioned with the policy: to change
-- the rule is to publish the next version. Without `mode = automatic`, decision makers or `decider` (see header).
CREATE TABLE tess.routing_policies (
  tenant_id                fundacao.identifier NOT NULL,
  workspace_id             fundacao.identifier NOT NULL,
  policy_id                fundacao.identifier NOT NULL,
  version                  integer NOT NULL CHECK (version > 0),
  mode                     text NOT NULL CHECK (mode IN ('fixed', 'rules')),
  allowed_models           jsonb NOT NULL CHECK (jsonb_typeof(allowed_models) = 'array' AND jsonb_array_length(allowed_models) BETWEEN 1 AND 200),
  regions                  jsonb NOT NULL CHECK (jsonb_typeof(regions) = 'array' AND jsonb_array_length(regions) BETWEEN 1 AND 50),
  retention                text NOT NULL CHECK (retention IN ('none', 'provider_policy')),
  external_context_allowed boolean NOT NULL,
  budget_usd               text NOT NULL CHECK (budget_usd ~ '^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$' AND length(budget_usd) <= 64),
  rules                    jsonb CHECK (rules IS NULL OR (jsonb_typeof(rules) = 'object' AND jsonb_typeof(rules -> 'pinnedByMode') = 'object')),
  created_by               fundacao.identifier NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, policy_id, version),
  -- Fixed mode: a model fixed for each type of application.
  CONSTRAINT routing_policies_fixed_has_rules CHECK (mode <> 'fixed' OR (
    rules #> '{pinnedByMode,ask}' IS NOT NULL AND rules #> '{pinnedByMode,explain}' IS NOT NULL AND rules #> '{pinnedByMode,act}' IS NOT NULL))
);

-- A line by call to the router that has even decided a model. What the call guard is the decision, attempts, use that the provider
-- has informed and response; PROMPT is not saved (only the digest). Tokens and zero cost with `not_measured` when the provider
-- does not inform: nothing is estimated. The application only updates the scroll columns; the rest of the line is immutable.
CREATE TABLE tess.invocations (
  tenant_id       fundacao.identifier NOT NULL,
  workspace_id    fundacao.identifier NOT NULL,
  invocation_id   fundacao.identifier NOT NULL,
  mode            text NOT NULL CHECK (mode IN ('ask', 'explain', 'act')),
  requester_id    fundacao.identifier NOT NULL,
  request_id      text NOT NULL CHECK (length(request_id) BETWEEN 1 AND 128),
  agent           jsonb NOT NULL CHECK (jsonb_typeof(agent) = 'object'),
  conversation    jsonb NOT NULL CHECK (jsonb_typeof(conversation) = 'object'),
  prompt_template jsonb NOT NULL CHECK (jsonb_typeof(prompt_template) = 'object'),
  prompt_digest   text NOT NULL CHECK (prompt_digest ~ '^sha256:[a-f0-9]{64}$'),
  parameters      jsonb NOT NULL CHECK (jsonb_typeof(parameters) = 'object'),
  sources         jsonb NOT NULL CHECK (jsonb_typeof(sources) = 'array'),
  memory_ids      jsonb NOT NULL CHECK (jsonb_typeof(memory_ids) = 'array'),
  policy_version  fundacao.identifier NOT NULL,
  budget          jsonb NOT NULL CHECK (jsonb_typeof(budget) = 'object'),
  steps_read      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(steps_read) = 'array'),
  provider        jsonb NOT NULL CHECK (jsonb_typeof(provider) = 'object'),
  model           jsonb NOT NULL CHECK (jsonb_typeof(model) = 'object'),
  model_revision  text,
  reproducibility text NOT NULL CHECK (reproducibility IN ('pinned', 'provider_unversioned')),
  routing         jsonb NOT NULL CHECK (jsonb_typeof(routing) = 'object'),
  attempts        jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(attempts) = 'array'),
  usage           jsonb NOT NULL CHECK (jsonb_typeof(usage) = 'object'),
  state           text NOT NULL CHECK (state IN ('accepted', 'running', 'succeeded', 'failed', 'canceled')),
  answer          text CHECK (answer IS NULL OR length(answer) <= 200000),
  proposal        jsonb CHECK (proposal IS NULL OR jsonb_typeof(proposal) = 'object'),
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, invocation_id),
  -- Contract: Act only ends with the proposal; Ask and Explain never have a proposal and end with the answer.
  CONSTRAINT invocations_act_proposal CHECK ((mode = 'act' OR proposal IS NULL) AND (mode <> 'act' OR state <> 'succeeded' OR proposal IS NOT NULL)),
  CONSTRAINT invocations_ask_answer CHECK (mode = 'act' OR state <> 'succeeded' OR answer IS NOT NULL)
);
CREATE INDEX invocations_by_requester ON tess.invocations (tenant_id, workspace_id, requester_id, created_at DESC);

ALTER TABLE tess.providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.providers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.providers
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE tess.models ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.models FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.models
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE tess.routing_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.routing_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.routing_policies
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE tess.invocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.invocations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.invocations
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

-- Minimum privileges: revisions and versions are immutable (INSERT and SELECT). Invocation only updates the progress.
GRANT SELECT, INSERT ON tess.providers TO datacube_app;
GRANT SELECT, INSERT ON tess.models TO datacube_app;
GRANT SELECT, INSERT ON tess.routing_policies TO datacube_app;
GRANT SELECT, INSERT ON tess.invocations TO datacube_app;
GRANT UPDATE (provider, model, model_revision, reproducibility, routing, attempts, usage, state, answer, proposal, updated_at) ON tess.invocations TO datacube_app;

RESET ROLE;
