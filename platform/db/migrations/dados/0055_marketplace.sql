-- DAT-287: Real Marketplace records. Grants are provenance of canonical policies, never ACL reading.
SET LOCAL ROLE dados_owner;
CREATE TABLE dados.marketplace_providers (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, provider_id fundacao.identifier NOT NULL,
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 128 AND name=btrim(name)),
 description text NOT NULL CHECK(length(description)<=10000), website text NOT NULL CHECK(length(website)<=2048),
 created_by fundacao.identifier NOT NULL, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,provider_id)
);
CREATE UNIQUE INDEX marketplace_providers_name ON dados.marketplace_providers(tenant_id,workspace_id,lower(name));
CREATE TABLE dados.marketplace_listings (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, listing_id fundacao.identifier NOT NULL,
 provider_id fundacao.identifier NOT NULL, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 128 AND name=btrim(name)),
 definition jsonb NOT NULL CHECK(jsonb_typeof(definition)='object' AND octet_length(definition::text)<=100000),
 state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','published','unpublished','archived')),
 publication jsonb CHECK(publication IS NULL OR jsonb_typeof(publication)='object' AND octet_length(publication::text)<=2000000),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0), published_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,listing_id),
 FOREIGN KEY(tenant_id,workspace_id,provider_id) REFERENCES dados.marketplace_providers(tenant_id,workspace_id,provider_id)
);
CREATE UNIQUE INDEX marketplace_listings_name ON dados.marketplace_listings(tenant_id,workspace_id,provider_id,lower(name)) WHERE state<>'archived';
CREATE TABLE dados.marketplace_access (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, access_id fundacao.identifier NOT NULL,
 listing_id fundacao.identifier NOT NULL, subject_id fundacao.identifier NOT NULL,
 requester jsonb NOT NULL CHECK(jsonb_typeof(requester)='object' AND requester->>'subjectId'=subject_id AND requester->>'tenantId'=tenant_id AND requester->>'workspaceId'=workspace_id AND octet_length(requester::text)<=2000000),
 listing_name text NOT NULL, catalog_name text NOT NULL,
 status text NOT NULL CHECK(status IN ('Pending','Installed','Removed','Rejected','Cancelled')),
 terms_digest text NOT NULL CHECK(terms_digest ~ '^sha256:[a-f0-9]{64}$'), terms_accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 listing_revision integer NOT NULL CHECK(listing_revision>0), publication_digest text NOT NULL,
 company text NOT NULL CHECK(length(company)<=256), intended_use text NOT NULL CHECK(length(intended_use)<=2000),
 additional_comments text NOT NULL CHECK(length(additional_comments)<=4000),
 reviewed_at timestamptz, installed_at timestamptz,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,access_id),
 FOREIGN KEY(tenant_id,workspace_id,listing_id) REFERENCES dados.marketplace_listings(tenant_id,workspace_id,listing_id)
);
CREATE UNIQUE INDEX marketplace_access_live ON dados.marketplace_access(tenant_id,workspace_id,listing_id,subject_id) WHERE status IN('Pending','Installed');
CREATE TABLE dados.marketplace_grants (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, access_id fundacao.identifier NOT NULL,
 policy_workspace_id fundacao.identifier NOT NULL, policy_id fundacao.identifier NOT NULL,
 resource_kind text NOT NULL CHECK(resource_kind IN ('catalog','schema','dataset')), resource_id fundacao.identifier NOT NULL,
 PRIMARY KEY(tenant_id,policy_workspace_id,policy_id),
 FOREIGN KEY(tenant_id,workspace_id,access_id) REFERENCES dados.marketplace_access(tenant_id,workspace_id,access_id)
);
ALTER TABLE dados.marketplace_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.marketplace_providers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.marketplace_providers USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.marketplace_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.marketplace_listings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.marketplace_listings USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.marketplace_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.marketplace_access FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.marketplace_access USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE dados.marketplace_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.marketplace_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON dados.marketplace_grants USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON dados.marketplace_providers,dados.marketplace_listings,dados.marketplace_access,dados.marketplace_grants TO datacube_app;
RESET ROLE;
