-- CAT-07: opt-in and single-use Open credential activation. No secret is stored here.
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.metastores
 ADD COLUMN external_sharing_enabled boolean NOT NULL DEFAULT false,
 ADD COLUMN recipient_token_lifetime_seconds integer NOT NULL DEFAULT 2592000
 CHECK(recipient_token_lifetime_seconds BETWEEN 1 AND 31536000);
ALTER TABLE dados.open_share_recipients
 ADD COLUMN authentication_type text NOT NULL DEFAULT 'local' CHECK(authentication_type IN('local','open')),
 ADD COLUMN revoked_at timestamptz;
ALTER TABLE dados.open_share_recipients ADD CONSTRAINT open_recipient_native_service
 CHECK(authentication_type<>'open' OR subject_kind='service' AND consumer_workspace_id=workspace_id);

CREATE TABLE dados.open_share_recipient_activations (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 recipient_id fundacao.identifier NOT NULL,
 activation_id fundacao.identifier NOT NULL,
 service_id fundacao.identifier NOT NULL,
 state text NOT NULL DEFAULT 'unused' CHECK(state IN('unused','consumed','revoked')),
 metastore_revision integer NOT NULL CHECK(metastore_revision>0),
 token_lifetime_seconds integer NOT NULL CHECK(token_lifetime_seconds BETWEEN 1 AND 31536000),
 token_expires_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 credential_id uuid,
 consumed_at timestamptz,
 revoked_at timestamptz,
 created_by fundacao.identifier NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,activation_id),
 FOREIGN KEY(tenant_id,workspace_id,recipient_id) REFERENCES dados.open_share_recipients(tenant_id,workspace_id,recipient_id),
 CHECK(expires_at<=token_expires_at AND token_expires_at>created_at),
 CHECK((credential_id IS NULL)=(consumed_at IS NULL)),
 CHECK(state<>'unused' OR credential_id IS NULL AND revoked_at IS NULL),
 CHECK(state<>'consumed' OR credential_id IS NOT NULL AND revoked_at IS NULL),
 CHECK((state='revoked')=(revoked_at IS NOT NULL))
);
CREATE UNIQUE INDEX open_recipient_activation_unused ON dados.open_share_recipient_activations(tenant_id,workspace_id,recipient_id) WHERE state='unused';
CREATE INDEX open_recipient_activation_recipient ON dados.open_share_recipient_activations(tenant_id,workspace_id,recipient_id,created_at);
ALTER TABLE dados.open_share_recipient_activations ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_share_recipient_activations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_share_recipient_activations
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON dados.open_share_recipient_activations TO datacube_app;
RESET ROLE;
