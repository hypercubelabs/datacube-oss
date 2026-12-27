-- DAT-248 (WSP-01): Git folders and Git credentials per person (Settings › Linked accounts), as in Databricks.
-- Additive: two new tables and two new system folder roles. No existing data changes.
--  - git_credentials: provider, user and token REFERENCE in the vault (fundacao.secrets, id "git.*"; the token never stays here.
--  - git_folders: the workspace folder (fundacao.assets, kind folder) linked to a remote repository, with branch, commit base and
--    commit base tree (path, mode, hash and, for what became workspace item, the summary of imported content).
--  - Repos: system folder at Workspace root and a folder per person inside it (Repos/<e-mail>), created by Home bootstrap.
--  - job_checkouts (JOB-07): hidden folder, without parent, of each person who executes job with code in Git; guard the notebook searched from the provider.
SET LOCAL ROLE fundacao_owner;

CREATE TABLE fundacao.git_credentials (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, credential_id fundacao.identifier NOT NULL,
  subject_id fundacao.identifier NOT NULL,
  provider text NOT NULL CHECK (provider IN ('gitHub','gitHubEnterprise','bitbucketCloud','bitbucketServer','azureDevOpsServices','gitLab','gitLabEnterpriseEdition','awsCodeCommit')),
  username text NOT NULL CHECK (length(username) BETWEEN 1 AND 256 AND username !~ '[[:cntrl:]]'),
  secret_ref jsonb NOT NULL CHECK (jsonb_typeof(secret_ref) = 'object' AND secret_ref->>'id' LIKE 'git.%'),
  is_default boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, credential_id)
);
CREATE UNIQUE INDEX git_credentials_default ON fundacao.git_credentials (tenant_id, workspace_id, subject_id, provider) WHERE is_default;
CREATE INDEX git_credentials_subject ON fundacao.git_credentials (tenant_id, workspace_id, subject_id);
ALTER TABLE fundacao.git_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.git_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.git_credentials USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE, DELETE ON fundacao.git_credentials TO datacube_app;

CREATE TABLE fundacao.git_folders (
  tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL, folder_id fundacao.identifier NOT NULL,
  url text NOT NULL CHECK (url ~ '^https://[^\s/@:]+/[^\s@?#]+$' AND length(url) <= 2048),
  provider text NOT NULL CHECK (provider IN ('gitHub','gitHubEnterprise','bitbucketCloud','bitbucketServer','azureDevOpsServices','gitLab','gitLabEnterpriseEdition','awsCodeCommit')),
  branch text NOT NULL CHECK (length(branch) BETWEEN 1 AND 255),
  -- Commit base (the last searched or sent) and if the branch already exists in the remote (branch created here only exists there after the first push).
  head_commit text CHECK (head_commit ~ '^[0-9a-f]{40}$'),
  head_message text CHECK (head_message IS NULL OR length(head_message) <= 4000),
  head_author text CHECK (head_author IS NULL OR length(head_author) <= 512),
  head_at timestamptz,
  branch_published boolean NOT NULL DEFAULT true,
  base_tree jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(base_tree) = 'array'),
  created_by fundacao.identifier NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, folder_id)
);
ALTER TABLE fundacao.git_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.git_folders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fundacao.git_folders USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON fundacao.git_folders TO datacube_app;

ALTER TABLE fundacao.assets DROP CONSTRAINT assets_workspace_role_check;
ALTER TABLE fundacao.assets ADD CONSTRAINT assets_workspace_role_check CHECK (workspace_role IN ('root', 'users', 'shared', 'home', 'drafts', 'groups', 'repos', 'repos_home', 'job_checkouts'));
DROP INDEX fundacao.workspace_system_folders;
CREATE UNIQUE INDEX workspace_system_folders ON fundacao.assets (tenant_id, workspace_id, workspace_role) WHERE workspace_role IN ('root', 'users', 'shared', 'groups', 'repos');
RESET ROLE;
