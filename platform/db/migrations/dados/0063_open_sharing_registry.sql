-- CAT-07: local register of shares and recipients. It does not create credential,
-- membership, binding or reading policy; data granting is a separate operation.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.open_shares (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 share_id fundacao.identifier NOT NULL,
 name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
 description text NOT NULL CHECK (length(description)<=255),
 owner_subject_id fundacao.identifier NOT NULL,
 owner_kind text NOT NULL CHECK (owner_kind IN ('human','service')),
 revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id,workspace_id,share_id)
);
CREATE UNIQUE INDEX open_shares_name ON dados.open_shares(tenant_id,workspace_id,name);
CREATE TABLE dados.open_share_recipients (
 tenant_id fundacao.identifier NOT NULL,
 workspace_id fundacao.identifier NOT NULL,
 recipient_id fundacao.identifier NOT NULL,
 name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_]{0,62}$'),
 description text NOT NULL CHECK (length(description)<=255),
 consumer_workspace_id fundacao.identifier NOT NULL,
 subject_id fundacao.identifier NOT NULL,
 subject_kind text NOT NULL CHECK (subject_kind IN ('human','service')),
 owner_subject_id fundacao.identifier NOT NULL,
 owner_kind text NOT NULL CHECK (owner_kind IN ('human','service')),
 revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id,workspace_id,recipient_id)
);
CREATE UNIQUE INDEX open_share_recipients_name ON dados.open_share_recipients(tenant_id,workspace_id,name);
ALTER TABLE dados.open_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_shares FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_shares
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.open_share_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.open_share_recipients FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.open_share_recipients
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON dados.open_shares,dados.open_share_recipients TO datacube_app;
RESET ROLE;
