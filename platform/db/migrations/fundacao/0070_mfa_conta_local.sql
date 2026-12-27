-- DAT-272 (SET-06): two-factor authentication at the local login, such as Databricks' "Manage MFA" (authenticator application, TOTP).
-- The authenticator's secret is only encrypted (AES-256-GCM with the installation vault key, AAD attached to the account and factor); the recovery
-- codes are only as SHA-256. last_step prevents reusing the same code; failed_count and locked_until are holding off on a follow-up attempt.
-- mfa_verified_tokens guard the fingerprint (SHA-256 of the signed content) of each token that has passed the second factor: with the active
-- factor, the API identity refuses any other token from the account (including Bearer out of the browser). No existing line changes.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.local_mfa (
  tenant_id fundacao.identifier NOT NULL,
  subject_id fundacao.identifier NOT NULL,
  factor_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','active')),
  key_id text NOT NULL CHECK (key_id ~ '^[a-f0-9]{16}$'),
  nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
  ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 17 AND 128),
  recovery_hashes text[] NOT NULL DEFAULT '{}' CHECK (cardinality(recovery_hashes) <= 10 AND array_to_string(recovery_hashes, ',') ~ '^([a-f0-9]{64}(,[a-f0-9]{64})*)?$'),
  last_step bigint NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  activated_at timestamptz,
  CHECK ((state = 'active') = (activated_at IS NOT NULL)),
  PRIMARY KEY (tenant_id, subject_id),
  FOREIGN KEY (tenant_id, subject_id) REFERENCES fundacao.local_accounts (tenant_id, subject_id) ON DELETE CASCADE
);
ALTER TABLE fundacao.local_mfa ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.local_mfa FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.local_mfa
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON fundacao.local_mfa TO datacube_app;

CREATE TABLE fundacao.mfa_verified_tokens (
  tenant_id fundacao.identifier NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  subject_id fundacao.identifier NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, fingerprint)
);
CREATE INDEX mfa_verified_tokens_expiry ON fundacao.mfa_verified_tokens (tenant_id, expires_at);
ALTER TABLE fundacao.mfa_verified_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.mfa_verified_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.mfa_verified_tokens
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, DELETE ON fundacao.mfa_verified_tokens TO datacube_app;
RESET ROLE;
