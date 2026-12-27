-- operacao/0001: backup and restoration (DAT-35, A07).
-- Own schema and own owner (operacao_owner: NOLOGIN, without BYPASSRLS), as ADR-20 commands. Every table has ENABLE
-- + FORCE ROW LEVEL SECURITY and policy by app.tenant_id. Each table is the canonical_storage of a group concept:
--   operacao.backups backup backup concept Backup (the registration of a verified backup package)
--   operacao.restore_plans restore-plan RestorePlan concept (the progress of a restoration in isolated project)
-- The installer tool (migration runner role in CLI): the application only READs. The routes GET /v1/backups/{id} and GET
-- /v1/restore-plans/{id} (administrator only) read from these tables; no backup is born by API route, because backup is
-- stopping writing and API is not for itself.
-- The guard hashes manifest of files and counts; keys and secrets never enter here or in the data package.
-- This migration runs like the migrating role (superuser), such as fundacao/0001.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'operacao_owner') THEN
    CREATE ROLE operacao_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
ALTER ROLE operacao_owner NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

CREATE SCHEMA operacao AUTHORIZATION operacao_owner;
-- The Schema Operation owner uses the fundacao.identifier domain (only USAGE in schema; no Foundation table).
GRANT USAGE ON SCHEMA fundacao TO operacao_owner;

SET LOCAL ROLE operacao_owner;

REVOKE ALL ON SCHEMA operacao FROM PUBLIC;
GRANT USAGE ON SCHEMA operacao TO datacube_app;

-- One record per tenant and per backup: the package covers the entire installation, and each tenant with members sees
-- (if administrator) the same receipt. The full manifest is in `manifest`; the rest are the columns that read and retain use.
CREATE TABLE operacao.backups (
  tenant_id       fundacao.identifier NOT NULL,
  backup_id       fundacao.identifier NOT NULL,
  installation_id fundacao.identifier NOT NULL,
  state           text NOT NULL CHECK (state IN ('pending', 'running', 'verified', 'failed', 'expired')),
  manifest_digest text NOT NULL CHECK (manifest_digest ~ '^sha256:[a-f0-9]{64}$'),
  manifest        jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'object'),
  retain_until    timestamptz NOT NULL,
  legal_hold      boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL,
  recorded_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, backup_id),
  CONSTRAINT backups_manifest_id CHECK ((manifest ->> 'backupId' = backup_id) IS TRUE),
  -- The contract requires keys kept aside: the manifesto declares this and the database refuses one that says otherwise.
  CONSTRAINT backups_keys_apart CHECK (((manifest -> 'keys' ->> 'storedSeparately') = 'true') IS TRUE)
);

-- Restore plan. It exists in the RESTAURADA installation (the destination): the record is born when the restoree starts and the line only
-- reaches `traffic_allowed` after reapplying the exclusion ledger and reconciling the logical catalog with the physicist.
CREATE TABLE operacao.restore_plans (
  tenant_id                 fundacao.identifier NOT NULL,
  plan_id                   fundacao.identifier NOT NULL,
  backup_id                 fundacao.identifier NOT NULL,
  target_installation_id    fundacao.identifier NOT NULL,
  state                     text NOT NULL CHECK (state IN ('planned', 'approved', 'restoring', 'reconciling', 'verified', 'failed')),
  deletion_ledger           jsonb NOT NULL CHECK (jsonb_typeof(deletion_ledger) = 'object'),
  reapplied_deletion_ledger boolean NOT NULL DEFAULT false,
  reconciliation_report     jsonb CHECK (reconciliation_report IS NULL OR jsonb_typeof(reconciliation_report) = 'object'),
  traffic_allowed           boolean NOT NULL DEFAULT false,
  -- What still keeps the traffic closed (field and motive, as in the details of the Problem). Empty only when the traffic opens.
  pending                   jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(pending) = 'array'),
  revision                  integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at                timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at                timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, plan_id),
  -- The invariant of the RestorePlan contract, on the database: traffic only opens with the reapplied ledger, the recorded
  -- reconciliation report, the verified plan and no pending.
  CONSTRAINT restore_plans_traffic_gate CHECK (
    NOT traffic_allowed
    OR (state = 'verified' AND reapplied_deletion_ledger AND reconciliation_report IS NOT NULL AND pending = '[]'::jsonb)
  ),
  CONSTRAINT restore_plans_verified_has_report CHECK (state <> 'verified' OR (reapplied_deletion_ledger AND reconciliation_report IS NOT NULL))
);

ALTER TABLE operacao.backups ENABLE ROW LEVEL SECURITY;
ALTER TABLE operacao.backups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON operacao.backups
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE operacao.restore_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE operacao.restore_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON operacao.restore_plans
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

-- Minimal privileges: the application only reads. The backup and restore tool records with migrating role.
GRANT SELECT ON operacao.backups TO datacube_app;
GRANT SELECT ON operacao.restore_plans TO datacube_app;

RESET ROLE;
