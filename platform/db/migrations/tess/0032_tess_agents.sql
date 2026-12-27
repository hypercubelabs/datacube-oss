-- DAT-83: Genie agents and private conversations. The definition is canonical in Tess.
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.genie_agents (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  agent_id fundacao.identifier NOT NULL, owner_subject_id fundacao.identifier NOT NULL,
  revision integer NOT NULL CHECK (revision > 0), body jsonb NOT NULL CHECK (jsonb_typeof(body)='object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, agent_id)
);
CREATE TABLE tess.genie_conversations (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
  conversation_id fundacao.identifier NOT NULL, agent_id fundacao.identifier NOT NULL, subject_id fundacao.identifier NOT NULL,
  revision integer NOT NULL CHECK (revision > 0), body jsonb NOT NULL CHECK (jsonb_typeof(body)='object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, conversation_id),
  FOREIGN KEY (tenant_id,workspace_id,agent_id) REFERENCES tess.genie_agents(tenant_id,workspace_id,agent_id)
);
CREATE INDEX genie_conversations_private ON tess.genie_conversations(tenant_id,workspace_id,agent_id,subject_id,created_at DESC);
ALTER TABLE tess.genie_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.genie_agents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.genie_agents USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
ALTER TABLE tess.genie_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.genie_conversations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.genie_conversations USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON tess.genie_agents,tess.genie_conversations TO datacube_app;
RESET ROLE;
