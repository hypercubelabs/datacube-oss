-- DAT-96: Accredital belongs to Applications. No recoverable secret.
SET LOCAL ROLE aplicacoes_owner;
CREATE TABLE aplicacoes.credentials (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 credential_id uuid NOT NULL, subject_id fundacao.identifier NOT NULL,
 subject_kind text NOT NULL CHECK(subject_kind IN ('human','service')),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
 verifier text NOT NULL CHECK(verifier ~ '^[a-f0-9]{64}$'),
 scopes jsonb NOT NULL CHECK(jsonb_typeof(scopes)='array' AND jsonb_array_length(scopes) BETWEEN 1 AND 8),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz NOT NULL,
 revoked_at timestamptz, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 rate_window bigint NOT NULL DEFAULT 0, rate_count integer NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,credential_id), CHECK(expires_at>created_at)
);
CREATE INDEX credentials_subject ON aplicacoes.credentials(tenant_id,workspace_id,subject_id,credential_id);
ALTER TABLE aplicacoes.credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON aplicacoes.credentials
 USING(tenant_id=current_setting('app.tenant_id',true))
 WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
GRANT SELECT,INSERT ON aplicacoes.credentials TO datacube_app;
GRANT UPDATE(revoked_at,revision,rate_window,rate_count) ON aplicacoes.credentials TO datacube_app;
RESET ROLE;
