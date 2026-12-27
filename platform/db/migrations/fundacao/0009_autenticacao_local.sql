-- DAT-55: credentials continue in Dex. Here remain local bond, recovery and revocation.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.local_accounts (
  tenant_id fundacao.identifier NOT NULL,
  email text NOT NULL CHECK (email = lower(email) AND length(email) <= 254),
  user_id text NOT NULL,
  subject_id fundacao.identifier NOT NULL,
  pending_admin boolean NOT NULL DEFAULT false,
  provision_pending boolean NOT NULL DEFAULT false,
  migration_digest text CHECK (migration_digest ~ '^[a-f0-9]{64}$'),
  recovery_hash text CHECK (recovery_hash ~ '^[a-f0-9]{64}$'),
  invalid_before bigint NOT NULL DEFAULT 0,
  resetting boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, email),
  UNIQUE (tenant_id, subject_id)
);
ALTER TABLE fundacao.local_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.local_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.local_accounts
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE ON fundacao.local_accounts TO datacube_app;
CREATE TABLE fundacao.local_setup (
  tenant_id fundacao.identifier PRIMARY KEY,
  ticket_hash text NOT NULL,
  browser_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
ALTER TABLE fundacao.local_setup ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.local_setup FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.local_setup
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE ON fundacao.local_setup TO datacube_app;
RESET ROLE;
