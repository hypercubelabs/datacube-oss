-- DAT-74: Private reservation before cost. Receipts are retained; no automatic repetition after interruption.
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.assistant_responses (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  response_id fundacao.identifier NOT NULL,
  subject_id fundacao.identifier NOT NULL,
  operation text NOT NULL CHECK (operation IN ('sql.generate','sql.explain','sql.fix','catalog.describe','catalog.ask','dashboard.widget')),
  input_digest text NOT NULL CHECK (input_digest ~ '^sha256:[a-f0-9]{64}$'),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  state text NOT NULL CHECK (state IN ('reserved','running','succeeded','failed')),
  request jsonb NOT NULL CHECK (jsonb_typeof(request)='object'),
  evidence_digest text NOT NULL,
  agent jsonb,
  conversation jsonb,
  body jsonb CHECK (jsonb_typeof(body)='object'),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '7 days',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, response_id),
  UNIQUE (tenant_id,workspace_id,subject_id,operation,idempotency_key)
);
CREATE INDEX assistant_responses_subject_created ON tess.assistant_responses (tenant_id,workspace_id,subject_id,created_at DESC);
ALTER TABLE tess.assistant_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.assistant_responses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.assistant_responses USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON tess.assistant_responses TO datacube_app;
RESET ROLE;
