SET LOCAL ROLE tess_owner;
CREATE TABLE tess.semantic_indexes (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,index_id fundacao.identifier NOT NULL,
 requester_id fundacao.identifier NOT NULL,requester_kind text NOT NULL CHECK(requester_kind IN ('human','service')),purpose text NOT NULL,
 name text NOT NULL,config jsonb NOT NULL,revision integer NOT NULL DEFAULT 1,active_generation integer NOT NULL DEFAULT 0,
 state text NOT NULL CHECK(state IN ('queued','building','ready','failed','stale')),model_digest text NOT NULL,
 attempts integer NOT NULL DEFAULT 0,fence integer NOT NULL DEFAULT 0,lease_until timestamptz,retry_at timestamptz,error_code text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(tenant_id,workspace_id,index_id)
);
CREATE TABLE tess.semantic_chunks (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,index_id fundacao.identifier NOT NULL,generation integer NOT NULL,
 chunk_id fundacao.identifier NOT NULL,body jsonb NOT NULL,vector real[] NOT NULL CHECK(array_length(vector,1)=384),
 PRIMARY KEY(tenant_id,workspace_id,index_id,generation,chunk_id),FOREIGN KEY(tenant_id,workspace_id,index_id) REFERENCES tess.semantic_indexes ON DELETE CASCADE
);
CREATE TABLE tess.semantic_searches (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,search_id fundacao.identifier NOT NULL,
 requester_id fundacao.identifier NOT NULL,requester_kind text NOT NULL CHECK(requester_kind IN ('human','service')),purpose text NOT NULL,
 query_text text NOT NULL,index_ids jsonb NOT NULL,result_limit integer NOT NULL,query_vector real[],target_generations jsonb NOT NULL,
 state text NOT NULL CHECK(state IN ('queued','running','succeeded','failed','canceled')),attempts integer NOT NULL DEFAULT 0,fence integer NOT NULL DEFAULT 0,
 lease_until timestamptz,retry_at timestamptz,error_code text,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,search_id)
);
CREATE INDEX semantic_indexes_pending ON tess.semantic_indexes(tenant_id,state,retry_at,lease_until) WHERE state IN ('queued','building');
CREATE INDEX semantic_searches_pending ON tess.semantic_searches(tenant_id,state,retry_at,lease_until) WHERE state IN ('queued','running');
ALTER TABLE tess.semantic_indexes ENABLE ROW LEVEL SECURITY;ALTER TABLE tess.semantic_indexes FORCE ROW LEVEL SECURITY;
ALTER TABLE tess.semantic_chunks ENABLE ROW LEVEL SECURITY;ALTER TABLE tess.semantic_chunks FORCE ROW LEVEL SECURITY;
ALTER TABLE tess.semantic_searches ENABLE ROW LEVEL SECURITY;ALTER TABLE tess.semantic_searches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.semantic_indexes TO tess_owner,datacube_app USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON tess.semantic_chunks TO tess_owner,datacube_app USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON tess.semantic_searches TO tess_owner,datacube_app USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY system_scan ON tess.semantic_indexes FOR SELECT TO datacube_system USING(state IN ('queued','building'));
CREATE POLICY system_scan ON tess.semantic_searches FOR SELECT TO datacube_system USING(state IN ('queued','running'));
GRANT SELECT,INSERT,UPDATE ON tess.semantic_indexes,tess.semantic_searches TO datacube_app;
GRANT SELECT,INSERT,DELETE ON tess.semantic_chunks TO datacube_app;
GRANT SELECT(tenant_id,state,retry_at,lease_until) ON tess.semantic_indexes,tess.semantic_searches TO datacube_system;
GRANT USAGE ON SCHEMA tess TO datacube_system;
RESET ROLE;
