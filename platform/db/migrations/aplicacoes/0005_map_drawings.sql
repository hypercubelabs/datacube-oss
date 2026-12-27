-- DAT-129: Personal drawings, explicit and revocable sharing.
SET LOCAL ROLE aplicacoes_owner;
CREATE TABLE aplicacoes.map_drawings (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  drawing_id fundacao.identifier NOT NULL,
  owner_subject_id fundacao.identifier NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  shared_with text[] NOT NULL DEFAULT '{}',
  deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, drawing_id)
);
ALTER TABLE aplicacoes.map_drawings ENABLE ROW LEVEL SECURITY;
ALTER TABLE aplicacoes.map_drawings FORCE ROW LEVEL SECURITY;
CREATE POLICY drawing_read ON aplicacoes.map_drawings FOR SELECT USING (
  tenant_id = nullif(current_setting('app.tenant_id', true), '')
  AND (owner_subject_id = nullif(current_setting('app.subject', true), '')
       OR nullif(current_setting('app.subject', true), '') = ANY(shared_with))
);
CREATE POLICY drawing_create ON aplicacoes.map_drawings FOR INSERT WITH CHECK (
  tenant_id = nullif(current_setting('app.tenant_id', true), '')
  AND owner_subject_id = nullif(current_setting('app.subject', true), '')
);
CREATE POLICY drawing_write ON aplicacoes.map_drawings FOR UPDATE USING (
  tenant_id = nullif(current_setting('app.tenant_id', true), '')
  AND owner_subject_id = nullif(current_setting('app.subject', true), '')
) WITH CHECK (
  tenant_id = nullif(current_setting('app.tenant_id', true), '')
  AND owner_subject_id = nullif(current_setting('app.subject', true), '')
);
GRANT SELECT, INSERT ON aplicacoes.map_drawings TO datacube_app;
GRANT UPDATE (revision, document, shared_with, deleted, updated_at) ON aplicacoes.map_drawings TO datacube_app;
RESET ROLE;
