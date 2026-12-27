SET LOCAL ROLE tess_owner;
CREATE TABLE tess.media_extractions (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 extraction_id fundacao.identifier NOT NULL, object_id fundacao.identifier NOT NULL, property_name fundacao.identifier NOT NULL,
 source jsonb NOT NULL CHECK (jsonb_typeof(source)='object'), source_digest text NOT NULL CHECK (source_digest ~ '^sha256:[a-f0-9]{64}$'), binding_digest text NOT NULL CHECK (binding_digest ~ '^sha256:[a-f0-9]{64}$'),
 mode text NOT NULL CHECK (mode IN ('auto','ocr','transcribe')), language text NOT NULL CHECK (language IN ('auto','pt','en')),
 requester_id fundacao.identifier NOT NULL, requester_kind text NOT NULL CHECK (requester_kind IN ('human','service')), purpose text NOT NULL,
 state text NOT NULL CHECK (state IN ('queued','running','succeeded','failed','stale')),
 attempts integer NOT NULL DEFAULT 0, fence integer NOT NULL DEFAULT 0, lease_until timestamptz, retry_at timestamptz,
 extractor_version text, error_code text, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz,
 PRIMARY KEY (tenant_id,workspace_id,extraction_id)
);
CREATE INDEX media_extractions_pending ON tess.media_extractions (tenant_id,state,retry_at,lease_until) WHERE state IN ('queued','running');
CREATE INDEX media_extractions_object ON tess.media_extractions (tenant_id,workspace_id,object_id,property_name,created_at,extraction_id);
CREATE TABLE tess.media_extraction_segments (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, extraction_id fundacao.identifier NOT NULL,
 segment_index integer NOT NULL CHECK(segment_index>=0), body jsonb NOT NULL CHECK(jsonb_typeof(body)='object'),
 PRIMARY KEY(tenant_id,workspace_id,extraction_id,segment_index),
 FOREIGN KEY(tenant_id,workspace_id,extraction_id) REFERENCES tess.media_extractions ON DELETE CASCADE
);
ALTER TABLE tess.media_extractions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.media_extractions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.media_extractions TO tess_owner,datacube_app USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE tess.media_extraction_segments ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.media_extraction_segments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.media_extraction_segments TO tess_owner,datacube_app USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY system_scan ON tess.media_extractions FOR SELECT TO datacube_system USING (state IN ('queued','running'));
GRANT SELECT,INSERT ON tess.media_extractions,tess.media_extraction_segments TO datacube_app;
GRANT UPDATE (state,attempts,fence,lease_until,retry_at,extractor_version,error_code,updated_at,completed_at) ON tess.media_extractions TO datacube_app;
GRANT SELECT (tenant_id,state,retry_at,lease_until) ON tess.media_extractions TO datacube_system;
GRANT USAGE ON SCHEMA tess TO datacube_system;
RESET ROLE;
