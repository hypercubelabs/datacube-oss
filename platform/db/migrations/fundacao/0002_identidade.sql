-- fundacao/0002: identity (DAT-30). Repeal of token/sesson and single bootstrap token.
-- Same standard as 0001: owner fundacao_owner, ENABLE + FORCE ROW LEVEL SECURITY, policy by app.tenant_id,
-- minimum privileges for datacube_app. Service accounts do not have table: are members with
-- subject_kind = 'service'. Values here are always hashes; No token, no jti or sid in the clear.

SET LOCAL ROLE fundacao_owner;

-- Repeal consulted on each request (one primary key reading): repealed today denies the next reading.
-- kind: jti (claim jti), sid (claim sid, whole session) or token (SHA-256 of compact token, for IdP without jti/sid).
-- reference_hash = sha256 of "<kind>:<value>". expires_at is the limit on which the line ceases to import (exp of
-- the token, or the end of the maximum life of the session): cleaning erases the expired ones.
CREATE TABLE fundacao.revocations (
  tenant_id      fundacao.identifier NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('jti', 'sid', 'token')),
  reference_hash text NOT NULL CHECK (reference_hash ~ '^sha256:[a-f0-9]{64}$'),
  subject_id     fundacao.identifier NOT NULL,
  reason         text NOT NULL CHECK (reason IN ('user_request', 'administrative', 'security')),
  revoked_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at     timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, kind, reference_hash)
);

-- Single installation token: only the SHA-256 hash of the secret is recorded (the secret has 256 random bits).
-- Single use (used_at) and validity (expires_at) are checked in the rescue UPDATE itself.
CREATE TABLE fundacao.bootstrap_tokens (
  tenant_id    fundacao.identifier NOT NULL,
  token_id     uuid NOT NULL DEFAULT gen_random_uuid(),
  token_hash   text NOT NULL CHECK (token_hash ~ '^sha256:[a-f0-9]{64}$'),
  workspace_id fundacao.identifier NOT NULL,
  groups       text[] NOT NULL DEFAULT '{admin}',
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  used_by      fundacao.identifier,
  PRIMARY KEY (tenant_id, token_id),
  UNIQUE (tenant_id, token_hash),
  CONSTRAINT bootstrap_tokens_window CHECK (expires_at > created_at),
  CONSTRAINT bootstrap_tokens_used CHECK ((used_at IS NULL) = (used_by IS NULL))
);

ALTER TABLE fundacao.revocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.revocations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.revocations
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE fundacao.bootstrap_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.bootstrap_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.bootstrap_tokens
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

-- Existing revocation is never undone: without UPDATE, and DELETE (cleaning) only achieves what has already won. RESTRICTIVE
-- soma-se (AND) policy to tenant isolation; a line still in place is simply not seen by DELETE.
GRANT SELECT, INSERT, DELETE ON fundacao.revocations TO datacube_app;
CREATE POLICY only_expired_delete ON fundacao.revocations AS RESTRICTIVE FOR DELETE
  USING (expires_at <= clock_timestamp());
-- The token only changes when used; it is never deleted or rewritten.
GRANT SELECT, INSERT ON fundacao.bootstrap_tokens TO datacube_app;
GRANT UPDATE (used_at, used_by) ON fundacao.bootstrap_tokens TO datacube_app;

RESET ROLE;
