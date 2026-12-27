-- DAT-178 T6: feedback cycle. The note (good or bad) is recorded with the answer: the invocation, version of each prompt and model. Only ids, versions and digests, never
-- text of the conversation. The bad list for human review reads from here; no evaluation case is born alone. Leaves along with the conversation (ON DELETE CASCADE).
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.message_feedback (
  tenant_id       fundacao.identifier NOT NULL,
  workspace_id    fundacao.identifier NOT NULL,
  conversation_id fundacao.identifier NOT NULL,
  message_id      fundacao.identifier NOT NULL,
  rating          text NOT NULL CHECK (rating IN ('good','bad')),
  rated_by        fundacao.identifier NOT NULL,
  invocation_id   text,
  prompts         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(prompts) = 'array' AND jsonb_array_length(prompts) <= 16),
  models          jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(models) = 'array' AND jsonb_array_length(models) <= 8),
  rated_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, conversation_id, message_id),
  FOREIGN KEY (tenant_id, workspace_id, conversation_id) REFERENCES tess.conversations ON DELETE CASCADE
);
CREATE INDEX message_feedback_bad ON tess.message_feedback (tenant_id, workspace_id, rated_at DESC) WHERE rating = 'bad';
ALTER TABLE tess.message_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.message_feedback FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.message_feedback USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON tess.message_feedback TO datacube_app;
RESET ROLE;
