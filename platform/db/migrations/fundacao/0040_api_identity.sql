-- DAT-96: service is canonical membership; additive name, without parallel identity.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.memberships ADD COLUMN service_name text CHECK(service_name IS NULL OR subject_kind='service' AND length(service_name) BETWEEN 1 AND 128);
GRANT UPDATE(service_name) ON fundacao.memberships TO datacube_app;
-- 64 fixed buckets: invalid entry never creates key by token/IP/tenant provided.
CREATE TABLE fundacao.api_rate_limits (
 tenant_id fundacao.identifier NOT NULL CHECK(tenant_id='api-auth'),
 bucket integer NOT NULL CHECK(bucket BETWEEN 0 AND 63),
 window_no bigint NOT NULL, attempts integer NOT NULL CHECK(attempts>0),
 PRIMARY KEY(tenant_id,bucket)
);
ALTER TABLE fundacao.api_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.api_rate_limits FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.api_rate_limits USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
GRANT SELECT,INSERT,UPDATE ON fundacao.api_rate_limits TO datacube_app;
RESET ROLE;
