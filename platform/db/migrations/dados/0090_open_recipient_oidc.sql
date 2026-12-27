-- CAT-07: Open recipient with OIDC federation. The recipient IdP signs the token; the Datacube guard only emits, audience, claim/valor
-- of the subject, required claims and the address of the JWKS. No secret, token or private key enters here.
-- Static SQL, without EXECUTE or SELECT INTO; the policy remains in this migration.
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.open_share_recipients DROP CONSTRAINT open_share_recipients_authentication_type_check;
ALTER TABLE dados.open_share_recipients ADD CONSTRAINT open_share_recipients_authentication_type_check
 CHECK (authentication_type IN ('local','open','oidc'));
-- Open and OIDC use a native service from the publishing workspace itself, without groups.
ALTER TABLE dados.open_share_recipients DROP CONSTRAINT open_recipient_native_service;
ALTER TABLE dados.open_share_recipients ADD CONSTRAINT open_recipient_native_service
 CHECK (authentication_type='local' OR subject_kind='service' AND consumer_workspace_id=workspace_id);

CREATE TABLE dados.open_share_recipient_oidc (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 recipient_id fundacao.identifier NOT NULL,
 issuer text NOT NULL CHECK (issuer ~ '^https?://' AND length(issuer) BETWEEN 8 AND 512),
 jwks_uri text CHECK (jwks_uri IS NULL OR (jwks_uri ~ '^https?://' AND length(jwks_uri) BETWEEN 8 AND 1024)),
 audience text NOT NULL CHECK (length(audience) BETWEEN 1 AND 256),
 subject_claim text NOT NULL DEFAULT 'sub' CHECK (subject_claim ~ '^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$'),
 subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 512),
 required_claims jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(required_claims)='object' AND octet_length(required_claims::text)<=4096),
 revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id,workspace_id,recipient_id),
 FOREIGN KEY (tenant_id,workspace_id,recipient_id) REFERENCES dados.open_share_recipients(tenant_id,workspace_id,recipient_id)
);
ALTER TABLE dados.open_share_recipient_oidc ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_share_recipient_oidc FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_share_recipient_oidc
 USING (tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON dados.open_share_recipient_oidc TO datacube_app;
RESET ROLE;
