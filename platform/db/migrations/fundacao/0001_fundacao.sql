-- fundacao/0001: Foundation transactional base (DAT-29, ADR-20).
-- Owner of schema and tables: fundacao_owner (NOLOGIN, without BYPASSRLS), never the application.
-- Application role: datacube_app, created without LOGIN here; the accreditation is provided outside of
-- migrations (bootstrap). Without SUPERUSER, without BYPASSRLS, without membership in fundacao_owner.
-- Insulation: every table has ENABLE + FORCE ROW LEVEL SECURITY and policy by
-- current_setting('app.tenant_id', true), defined by transaction (SET LOCAL) in withTenant().
-- Absent context (NULL) or empty context (''after the end of a transaction) does not match any line.
-- This migration runs on the runner transaction and the migrating role needs to be SUPERUSER: it creates cluster
-- roles, reaffirms its attributes (ALTER ROLE ... NOBYPASSRLS) and assumes fundacao_owner.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'fundacao_owner') THEN
    CREATE ROLE fundacao_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'datacube_app') THEN
    CREATE ROLE datacube_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
-- Roles are cluster: if already existed, security attributes are reaffirmed (LOGIN is not touched).
ALTER ROLE fundacao_owner NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
ALTER ROLE datacube_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA fundacao AUTHORIZATION fundacao_owner;

-- From here everything belongs to fundacao_owner (nothing gets the migrating role).
SET LOCAL ROLE fundacao_owner;

REVOKE ALL ON SCHEMA fundacao FROM PUBLIC;
GRANT USAGE ON SCHEMA fundacao TO datacube_app;

-- Same standard as the contract identifiers v1.
CREATE DOMAIN fundacao.identifier AS text
  CONSTRAINT identifier_format CHECK (VALUE ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$');

CREATE TABLE fundacao.memberships (
  tenant_id    fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  subject_id   fundacao.identifier NOT NULL,
  subject_kind text NOT NULL CHECK (subject_kind IN ('human', 'service')),
  groups       text[] NOT NULL DEFAULT '{}',
  state        text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'revoked')),
  revision     integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at   timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, subject_id),
  CONSTRAINT memberships_revoked CHECK ((state = 'revoked') = (revoked_at IS NOT NULL))
);

-- Only permission rules (deny by default); each version is immutable.
CREATE TABLE fundacao.policies (
  tenant_id       fundacao.identifier NOT NULL,
  workspace_id    fundacao.identifier NOT NULL,
  policy_id       fundacao.identifier NOT NULL,
  policy_version  integer NOT NULL CHECK (policy_version > 0),
  subject_kind    text NOT NULL CHECK (subject_kind IN ('human', 'service', 'group')),
  subject_id      fundacao.identifier NOT NULL,
  resource_kind   fundacao.identifier NOT NULL,
  resource_id     fundacao.identifier,
  operations      text[] NOT NULL CHECK (cardinality(operations) > 0),
  allowed_columns text[] NOT NULL DEFAULT '{}',
  row_filter_digest text CHECK (row_filter_digest ~ '^sha256:[a-f0-9]{64}$'),
  purpose         text CHECK (length(purpose) BETWEEN 1 AND 200),
  expires_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, policy_id, policy_version)
);

-- Append-only for the application (only INSERT and SELECT granted).
CREATE TABLE fundacao.audit (
  tenant_id      fundacao.identifier NOT NULL,
  workspace_id   fundacao.identifier NOT NULL,
  audit_id       uuid NOT NULL DEFAULT gen_random_uuid(),
  subject_id     fundacao.identifier NOT NULL,
  operation      fundacao.identifier NOT NULL,
  resource_kind  fundacao.identifier NOT NULL,
  resource_id    fundacao.identifier NOT NULL,
  decision       text NOT NULL CHECK (decision IN ('allowed', 'denied')),
  policy_version fundacao.identifier NOT NULL,
  request_id     fundacao.identifier NOT NULL,
  trace_id       fundacao.identifier,
  payload_digest text NOT NULL CHECK (payload_digest ~ '^sha256:[a-f0-9]{64}$'),
  transaction_id text NOT NULL DEFAULT pg_current_xact_id()::text,
  occurred_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, audit_id)
);

-- Events recorded in the same transaction as the change; delivers at least once (delivered_at).
CREATE TABLE fundacao.outbox (
  tenant_id         fundacao.identifier NOT NULL,
  workspace_id      fundacao.identifier NOT NULL,
  event_id          uuid NOT NULL DEFAULT gen_random_uuid(),
  sequence          bigint GENERATED ALWAYS AS IDENTITY,
  aggregate_id      fundacao.identifier NOT NULL,
  aggregate_version integer NOT NULL CHECK (aggregate_version > 0),
  event_type        fundacao.identifier NOT NULL,
  event_version     smallint NOT NULL DEFAULT 1 CHECK (event_version = 1),
  causation_id      fundacao.identifier NOT NULL,
  correlation_id    fundacao.identifier NOT NULL,
  payload           jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  occurred_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at      timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, event_id),
  UNIQUE (sequence)
);

-- Contract Scope: tenant + subject + operation + key. Even payload returns the recorded receipt.
CREATE TABLE fundacao.idempotency (
  tenant_id      fundacao.identifier NOT NULL,
  subject_id     fundacao.identifier NOT NULL,
  operation      fundacao.identifier NOT NULL,
  key            text NOT NULL CHECK (length(key) BETWEEN 1 AND 128),
  payload_digest text NOT NULL CHECK (payload_digest ~ '^sha256:[a-f0-9]{64}$'),
  receipt        jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at     timestamptz NOT NULL DEFAULT clock_timestamp() + interval '24 hours',
  PRIMARY KEY (tenant_id, subject_id, operation, key)
);

-- Registration of deletions that survives restoration (growing checkpoint without UPDATE/DELETE).
CREATE TABLE fundacao.deletion_ledger (
  tenant_id           fundacao.identifier NOT NULL,
  workspace_id        fundacao.identifier NOT NULL,
  ledger_id           uuid NOT NULL DEFAULT gen_random_uuid(),
  checkpoint          bigint GENERATED ALWAYS AS IDENTITY,
  resource_kind       fundacao.identifier NOT NULL,
  resource_id         fundacao.identifier NOT NULL,
  reason              text NOT NULL CHECK (reason IN ('user_request', 'retention', 'administrative')),
  deletion_request_id fundacao.identifier,
  recorded_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, ledger_id),
  UNIQUE (checkpoint),
  UNIQUE (tenant_id, workspace_id, resource_kind, resource_id)
);

ALTER TABLE fundacao.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.memberships
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE fundacao.policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.policies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.policies
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE fundacao.audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.audit
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE fundacao.outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.outbox
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE fundacao.idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.idempotency FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.idempotency
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE fundacao.deletion_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.deletion_ledger FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.deletion_ledger
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

-- Minimum application privileges. Identity columns do not require GRANT in sequence.
GRANT SELECT, INSERT ON fundacao.memberships TO datacube_app;
GRANT UPDATE (groups, state, revision, revoked_at) ON fundacao.memberships TO datacube_app;
GRANT SELECT, INSERT ON fundacao.policies TO datacube_app;
GRANT SELECT, INSERT ON fundacao.audit TO datacube_app;
-- INSERT per column without the columns identity (sequence, checkpoint): OVERRIDING SYSTEM VALUE would require privilege in
-- the column and the application could not forge position in the global order nor collide with that of another tenant.
GRANT SELECT ON fundacao.outbox TO datacube_app;
GRANT INSERT (tenant_id, workspace_id, event_id, aggregate_id, aggregate_version, event_type, event_version, causation_id, correlation_id, payload, occurred_at, delivered_at) ON fundacao.outbox TO datacube_app;
GRANT UPDATE (delivered_at) ON fundacao.outbox TO datacube_app;
GRANT SELECT, INSERT, DELETE ON fundacao.idempotency TO datacube_app;
GRANT SELECT ON fundacao.deletion_ledger TO datacube_app;
GRANT INSERT (tenant_id, workspace_id, ledger_id, resource_kind, resource_id, reason, deletion_request_id, recorded_at) ON fundacao.deletion_ledger TO datacube_app;

RESET ROLE;
