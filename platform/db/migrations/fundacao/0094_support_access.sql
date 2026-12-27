-- DAT-248 (SET-12): temporary Hypercube Labs support access to workspace (Settings > Advanced).
-- The deadline lives in membership (expires_at): expired, membership ceases to be valid in reading, without depending on scheduled routine.
-- The concession is a line per release; at most one opened by workspace. The invitation of the product (workspace_invitations) leads the person to registration.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.memberships ADD COLUMN expires_at timestamptz;
GRANT UPDATE (expires_at) ON fundacao.memberships TO datacube_app;
CREATE TABLE fundacao.workspace_support_access (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 grant_id fundacao.identifier NOT NULL, email text NOT NULL CHECK(email=lower(email) AND length(email)<=254),
 workspace_admin boolean NOT NULL DEFAULT false, invitation_id fundacao.identifier,
 subject_id fundacao.identifier, granted_by fundacao.identifier NOT NULL,
 granted_at timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz NOT NULL,
 ended_at timestamptz, ended_by fundacao.identifier, end_reason text CHECK(end_reason IN ('disabled','expired')),
 PRIMARY KEY(tenant_id,workspace_id,grant_id),
 CHECK((ended_at IS NULL)=(end_reason IS NULL))
);
CREATE UNIQUE INDEX workspace_support_access_open ON fundacao.workspace_support_access(tenant_id,workspace_id) WHERE ended_at IS NULL;
ALTER TABLE fundacao.workspace_support_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE fundacao.workspace_support_access FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON fundacao.workspace_support_access
 USING (tenant_id=current_setting('app.tenant_id',true) AND workspace_id=current_setting('app.identity_workspace',true))
 WITH CHECK (tenant_id=current_setting('app.tenant_id',true) AND workspace_id=current_setting('app.identity_workspace',true));
GRANT SELECT,INSERT,UPDATE ON fundacao.workspace_support_access TO datacube_app;
RESET ROLE;
