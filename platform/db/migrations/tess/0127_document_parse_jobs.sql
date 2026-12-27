-- DAT-248 (AIM-02): Durable Document Parsing work of Volume files (equivalent to Databricks ai_parse_document).
-- The queue follows that of media extractions (0036): lim with lease and fences, limited attempts, scan of the system role only by tenant/estado.
-- Additive: no existing table changes. Document text never stays here: it goes straight to the destination table by ingestion; the work
-- only keeps the result by file (path, state, count, error code).
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.document_parse_jobs (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, job_id fundacao.identifier NOT NULL,
 volume_id fundacao.identifier NOT NULL,
 paths jsonb NOT NULL CHECK (jsonb_typeof(paths)='array' AND jsonb_array_length(paths) BETWEEN 1 AND 50),
 destination jsonb NOT NULL CHECK (jsonb_typeof(destination)='object'),
 mode text NOT NULL CHECK (mode IN ('auto','ocr')), language text NOT NULL CHECK (language IN ('auto','pt','en')),
 requester_id fundacao.identifier NOT NULL, requester_kind text NOT NULL CHECK (requester_kind IN ('human','service')), purpose text NOT NULL,
 state text NOT NULL CHECK (state IN ('queued','running','succeeded','failed')),
 attempts integer NOT NULL DEFAULT 0, fence integer NOT NULL DEFAULT 0, lease_until timestamptz, retry_at timestamptz,
 files jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(files)='array' AND jsonb_array_length(files)<=50),
 row_count integer NOT NULL DEFAULT 0 CHECK (row_count>=0), connector_id text, import_id text, error_code text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz,
 PRIMARY KEY (tenant_id,workspace_id,job_id)
);
CREATE INDEX document_parse_jobs_pending ON tess.document_parse_jobs (tenant_id,state,retry_at,lease_until) WHERE state IN ('queued','running');
CREATE INDEX document_parse_jobs_recent ON tess.document_parse_jobs (tenant_id,workspace_id,requester_id,created_at DESC,job_id DESC);
ALTER TABLE tess.document_parse_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.document_parse_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.document_parse_jobs TO tess_owner,datacube_app USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY system_scan ON tess.document_parse_jobs FOR SELECT TO datacube_system USING (state IN ('queued','running'));
GRANT SELECT,INSERT ON tess.document_parse_jobs TO datacube_app;
GRANT UPDATE (state,attempts,fence,lease_until,retry_at,files,row_count,connector_id,import_id,error_code,updated_at,completed_at) ON tess.document_parse_jobs TO datacube_app;
GRANT SELECT (tenant_id,state,retry_at,lease_until) ON tess.document_parse_jobs TO datacube_system;
RESET ROLE;
