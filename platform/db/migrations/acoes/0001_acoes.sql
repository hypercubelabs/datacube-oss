-- acoes/0001: definitions of action, proposals, approvals and invocations (DAT-42, A09).
-- Own schema and own owner (acoes_owner: NOLOGIN, without BYPASSRLS), as ADR-20 commands. Every table has ENABLE + FORCE ROW LEVEL SECURITY
-- and policy by app.tenant_id. Each table is the canonical_storage of a group concept:
--   acoes.actions concept action ActionDefinition (immutable per version: the application only makes INSERT and SELECT)
--   acoes.proposals concept action-proposal ActionProposal (entry, readSet, effects and preview stay fixed; changes only the state)
--   acoes.approvals human Approval concept (one decision per proposal; only state changes: revoked or expired) acoes.invocations
--   action-invocation ActionInvocation concept with local receipt (only INSERT and SELECT; maximum one per proposal)
-- There is no writeback table or automation table: external effect and automation are FECHADOS in F2 (ADR-23). No line here decides access:
-- who read applies the policy of action and the type of object in the operation itself. Without foreign key to the schema of ontology (the owner of each
-- group is another role); the link with the object is the pair (type, object id) plus the read review, conferred by the service.
-- This migration runs like the migrating role (superuser), such as fundacao/0001.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'acoes_owner') THEN
    CREATE ROLE acoes_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
ALTER ROLE acoes_owner NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

CREATE SCHEMA acoes AUTHORIZATION acoes_owner;
-- The schema Actions owner uses the fundacao.identifier domain (only USAGE in schema; no Foundation table).
GRANT USAGE ON SCHEMA fundacao TO acoes_owner;

SET LOCAL ROLE acoes_owner;

REVOKE ALL ON SCHEMA acoes FROM PUBLIC;
GRANT USAGE ON SCHEMA acoes TO datacube_app;

-- One line per action version. Immutable. The current version is the largest version_no (creating the next is an compare-and-swap: the primary
-- key rejects two versions with the same number). `spec` guard the standard specification (entry, step, preconditions, invariants, deadlines);
-- ActionDefinition of the contract is derived from it, with function digests, preconditions and invariants.
CREATE TABLE acoes.actions (
  tenant_id      fundacao.identifier NOT NULL,
  workspace_id   fundacao.identifier NOT NULL,
  action_id      fundacao.identifier NOT NULL CHECK (action_id ~ '^[A-Za-z][A-Za-z0-9_-]{0,63}$'),
  version_no     integer NOT NULL CHECK (version_no > 0),
  spec           jsonb NOT NULL CHECK (jsonb_typeof(spec) = 'object'),
  spec_digest    text NOT NULL CHECK (spec_digest ~ '^sha256:[a-f0-9]{64}$'),
  policy_version fundacao.identifier NOT NULL,
  created_by     fundacao.identifier NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, action_id, version_no)
);

-- One line per proposal. The entry, the readSet (object and read REVIEW), the effects and digests never change after recorded (the application can only
-- change state, reason, revision and date): the service remakes the digests in the invocation and compares with those of approval. `origin_subject_id` is the
-- person who originated the proposal (the own, or that in the name of whom the delegated service proposed) and `delegate_subject_id` the service, when there is.
CREATE TABLE acoes.proposals (
  tenant_id          fundacao.identifier NOT NULL,
  workspace_id       fundacao.identifier NOT NULL,
  proposal_id        fundacao.identifier NOT NULL,
  action_id          fundacao.identifier NOT NULL,
  action_version_no  integer NOT NULL CHECK (action_version_no > 0),
  input              jsonb NOT NULL CHECK (jsonb_typeof(input) = 'object'),
  input_digest       text NOT NULL CHECK (input_digest ~ '^sha256:[a-f0-9]{64}$'),
  read_set           jsonb NOT NULL CHECK (jsonb_typeof(read_set) = 'array' AND jsonb_array_length(read_set) > 0),
  read_set_digest    text NOT NULL CHECK (read_set_digest ~ '^sha256:[a-f0-9]{64}$'),
  effects            jsonb NOT NULL CHECK (jsonb_typeof(effects) = 'array' AND jsonb_array_length(effects) > 0),
  preview_digest     text NOT NULL CHECK (preview_digest ~ '^sha256:[a-f0-9]{64}$'),
  proposed_by        text NOT NULL CHECK (proposed_by IN ('human', 'tess', 'automation')),
  origin_subject_id  fundacao.identifier NOT NULL,
  delegate_subject_id fundacao.identifier,
  state              text NOT NULL DEFAULT 'preview' CHECK (state IN ('preview', 'approved', 'rejected', 'expired', 'invalidated')),
  invalid_reason     text CHECK (invalid_reason IN ('policy_changed', 'revision_changed', 'object_removed', 'read_denied', 'definition_changed', 'digest_mismatch')),
  policy_version     fundacao.identifier NOT NULL,
  expires_at         timestamptz NOT NULL,
  revision           integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, proposal_id),
  FOREIGN KEY (tenant_id, workspace_id, action_id, action_version_no) REFERENCES acoes.actions (tenant_id, workspace_id, action_id, version_no),
  CONSTRAINT proposals_delegate_iff_tess CHECK ((proposed_by = 'tess') = (delegate_subject_id IS NOT NULL)),
  CONSTRAINT proposals_reason_iff_invalidated CHECK ((state = 'invalidated') = (invalid_reason IS NOT NULL))
);
CREATE INDEX proposals_by_action ON acoes.proposals (tenant_id, workspace_id, action_id, state);

-- A decision by proposal (the only restriction): approve or reject. Approval is only person (`subject_kind = 'human'`, in database as well) and is
-- valid once. After recorded only changes status (repeated by the approved, expired); never returns to `approved`.
CREATE TABLE acoes.approvals (
  tenant_id          fundacao.identifier NOT NULL,
  workspace_id       fundacao.identifier NOT NULL,
  approval_id        fundacao.identifier NOT NULL,
  proposal_id        fundacao.identifier NOT NULL,
  preview_digest     text NOT NULL CHECK (preview_digest ~ '^sha256:[a-f0-9]{64}$'),
  input_digest       text NOT NULL CHECK (input_digest ~ '^sha256:[a-f0-9]{64}$'),
  definition_version fundacao.identifier NOT NULL,
  read_set_digest    text NOT NULL CHECK (read_set_digest ~ '^sha256:[a-f0-9]{64}$'),
  subject_id         fundacao.identifier NOT NULL,
  subject_kind       text NOT NULL CHECK (subject_kind = 'human'),
  state              text NOT NULL CHECK (state IN ('approved', 'rejected', 'revoked', 'expired')),
  policy_version     fundacao.identifier NOT NULL,
  decided_at         timestamptz NOT NULL,
  expires_at         timestamptz NOT NULL,
  revoked_at         timestamptz,
  revision           integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (tenant_id, workspace_id, approval_id),
  UNIQUE (tenant_id, workspace_id, proposal_id),
  FOREIGN KEY (tenant_id, workspace_id, proposal_id) REFERENCES acoes.proposals (tenant_id, workspace_id, proposal_id),
  CONSTRAINT approvals_revoked_at CHECK ((state = 'revoked') = (revoked_at IS NOT NULL))
);

-- An invocation by proposal (the single restriction is the second barrier of "two submissions = one application": the first is the FOR UPDATE of
-- the proposal). There is only the invocation that COMMITOU; refusal leaves the audit trail and no line here. `receipt` is ActionReceipt.
CREATE TABLE acoes.invocations (
  tenant_id               fundacao.identifier NOT NULL,
  workspace_id            fundacao.identifier NOT NULL,
  invocation_id           fundacao.identifier NOT NULL,
  proposal_id             fundacao.identifier NOT NULL,
  approval_id             fundacao.identifier NOT NULL,
  subject_id              fundacao.identifier NOT NULL,
  idempotency_key         text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  expected_preview_digest text NOT NULL CHECK (expected_preview_digest ~ '^sha256:[a-f0-9]{64}$'),
  policy_version          fundacao.identifier NOT NULL,
  state                   text NOT NULL CHECK (state = 'committed'),
  receipt                 jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  created_at              timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, invocation_id),
  UNIQUE (tenant_id, workspace_id, proposal_id),
  FOREIGN KEY (tenant_id, workspace_id, proposal_id) REFERENCES acoes.proposals (tenant_id, workspace_id, proposal_id),
  FOREIGN KEY (tenant_id, workspace_id, approval_id) REFERENCES acoes.approvals (tenant_id, workspace_id, approval_id)
);

ALTER TABLE acoes.actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.actions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.actions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE acoes.proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.proposals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.proposals
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE acoes.approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.approvals
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE acoes.invocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.invocations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.invocations
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

-- Minimum privileges: definition and invocation are immutable (INSERT and SELECT); proposal and approval change only state. Nobody erases anything.
GRANT SELECT, INSERT ON acoes.actions TO datacube_app;
GRANT SELECT, INSERT ON acoes.invocations TO datacube_app;
GRANT SELECT, INSERT ON acoes.proposals TO datacube_app;
GRANT UPDATE (state, invalid_reason, revision, updated_at) ON acoes.proposals TO datacube_app;
GRANT SELECT, INSERT ON acoes.approvals TO datacube_app;
GRANT UPDATE (state, revoked_at, revision) ON acoes.approvals TO datacube_app;

RESET ROLE;
