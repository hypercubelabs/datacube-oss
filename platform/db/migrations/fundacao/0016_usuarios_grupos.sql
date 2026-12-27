-- DAT-80: Single registration of groups; associations continue in memberships.groups.
SET LOCAL ROLE fundacao_owner;
CREATE TABLE fundacao.workspace_groups (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 group_id fundacao.identifier NOT NULL, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
 created_by fundacao.identifier NOT NULL, revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 deleted boolean NOT NULL DEFAULT false, PRIMARY KEY(tenant_id,workspace_id,group_id)
);
CREATE INDEX workspace_groups_name ON fundacao.workspace_groups(tenant_id,workspace_id,lower(name)) WHERE NOT deleted;
-- Superuser Migrator reads all tenants; FORCE RLS of membership cannot hide legacy.
RESET ROLE;
-- Preserve existing IDs: grants already use these IDs.
INSERT INTO fundacao.workspace_groups(tenant_id,workspace_id,group_id,name,created_by)
 SELECT DISTINCT tenant_id,workspace_id,g,g,'system-installer' FROM fundacao.memberships CROSS JOIN LATERAL unnest(groups || ARRAY['admin','users']) g;
UPDATE fundacao.memberships SET groups=array_append(groups,'users'),revision=revision+1 WHERE subject_kind='human' AND NOT ('users'=ANY(groups));
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.workspace_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.workspace_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON fundacao.workspace_groups
 USING (tenant_id=current_setting('app.tenant_id',true) AND workspace_id=current_setting('app.identity_workspace',true))
 WITH CHECK (tenant_id=current_setting('app.tenant_id',true) AND workspace_id=current_setting('app.identity_workspace',true));
GRANT SELECT,INSERT,UPDATE ON fundacao.workspace_groups TO datacube_app;
CREATE TABLE fundacao.workspace_invitations (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 invitation_id fundacao.identifier NOT NULL, email text NOT NULL CHECK(email=lower(email) AND length(email)<=254),
 token_hash text NOT NULL CHECK(token_hash ~ '^[a-f0-9]{64}$'), workspace_admin boolean NOT NULL DEFAULT false,
 created_by fundacao.identifier NOT NULL, created_purpose text NOT NULL CHECK(length(created_purpose) BETWEEN 1 AND 200), expires_at timestamptz NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0), browser_hash text CHECK(browser_hash ~ '^[a-f0-9]{64}$'),
 account_subject_id fundacao.identifier, consumed_at timestamptz,
 PRIMARY KEY(tenant_id,workspace_id,invitation_id), UNIQUE(tenant_id,token_hash),
 CHECK(consumed_at IS NULL OR account_subject_id IS NOT NULL)
);
ALTER TABLE fundacao.workspace_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.workspace_invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON fundacao.workspace_invitations
 USING (tenant_id=current_setting('app.tenant_id',true) AND workspace_id=current_setting('app.identity_workspace',true))
 WITH CHECK (tenant_id=current_setting('app.tenant_id',true) AND workspace_id=current_setting('app.identity_workspace',true));
GRANT SELECT,INSERT,UPDATE ON fundacao.workspace_invitations TO datacube_app;
RESET ROLE;
