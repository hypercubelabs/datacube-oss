-- DAT-287: real SQL snippets; no prototype data is imported.
SET LOCAL ROLE transformacao_owner;
CREATE TABLE transformacao.query_snippets (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 snippet_id fundacao.identifier NOT NULL, owner_subject_id fundacao.identifier NOT NULL,
 trigger text NOT NULL CHECK (char_length(trigger) BETWEEN 1 AND 128 AND trigger !~ '[[:space:][:cntrl:]]'),
 description text NOT NULL CHECK (char_length(description)<=1000),
 code text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 100000),
 revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), deleted_at timestamptz,
 PRIMARY KEY (tenant_id,workspace_id,snippet_id)
);
CREATE UNIQUE INDEX query_snippets_owner_trigger ON transformacao.query_snippets(tenant_id,workspace_id,owner_subject_id,lower(trigger)) WHERE deleted_at IS NULL;
ALTER TABLE transformacao.query_snippets ENABLE ROW LEVEL SECURITY;
ALTER TABLE transformacao.query_snippets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON transformacao.query_snippets
 USING (tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON transformacao.query_snippets TO datacube_app;
GRANT UPDATE (trigger,description,code,revision,updated_at,deleted_at) ON transformacao.query_snippets TO datacube_app;
RESET ROLE;
