SET LOCAL ROLE tess_owner;
CREATE TABLE tess.studio_agents (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,agent_id fundacao.identifier NOT NULL,
 owner_subject_id fundacao.identifier NOT NULL,revision integer NOT NULL DEFAULT 1,published_version integer,body jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,agent_id)
);
CREATE TABLE tess.studio_agent_versions (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,agent_id fundacao.identifier NOT NULL,
 version integer NOT NULL,definition jsonb NOT NULL,tess_agent_id fundacao.identifier NOT NULL,published_by fundacao.identifier NOT NULL,
 published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,agent_id,version),FOREIGN KEY(tenant_id,workspace_id,agent_id) REFERENCES tess.studio_agents ON DELETE CASCADE
);
CREATE TABLE tess.studio_sessions (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,session_id fundacao.identifier NOT NULL,
 agent_id fundacao.identifier NOT NULL,version integer NOT NULL,subject_id fundacao.identifier NOT NULL,conversation_id fundacao.identifier NOT NULL,
 revision integer NOT NULL DEFAULT 1,body jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,workspace_id,session_id),FOREIGN KEY(tenant_id,workspace_id,agent_id) REFERENCES tess.studio_agents ON DELETE CASCADE
);
CREATE INDEX studio_sessions_agent ON tess.studio_sessions(tenant_id,workspace_id,agent_id,created_at DESC);
ALTER TABLE tess.studio_agents ENABLE ROW LEVEL SECURITY;ALTER TABLE tess.studio_agents FORCE ROW LEVEL SECURITY;
ALTER TABLE tess.studio_agent_versions ENABLE ROW LEVEL SECURITY;ALTER TABLE tess.studio_agent_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE tess.studio_sessions ENABLE ROW LEVEL SECURITY;ALTER TABLE tess.studio_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.studio_agents TO tess_owner,datacube_app USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON tess.studio_agent_versions TO tess_owner,datacube_app USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
CREATE POLICY tenant_isolation ON tess.studio_sessions TO tess_owner,datacube_app USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT,UPDATE ON tess.studio_agents,tess.studio_sessions TO datacube_app;
GRANT SELECT,INSERT ON tess.studio_agent_versions TO datacube_app;
RESET ROLE;
