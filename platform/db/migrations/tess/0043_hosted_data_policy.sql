-- DAT-196: what the administrator blocks from going to the cloud model (object type, dataset, memory). A line per VERSION,
-- immutable (only INSERT and SELECT); the current one is the largest version. No line, nothing is blocked (default = all allowed).
SET LOCAL ROLE tess_owner;
CREATE TABLE tess.hosted_data_policies (
  tenant_id    fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  version      integer NOT NULL CHECK (version > 0),
  allow_hosted_data boolean NOT NULL DEFAULT true,
  blocked      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(blocked) = 'array' AND jsonb_array_length(blocked) <= 200),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, workspace_id, version)
);
ALTER TABLE tess.hosted_data_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.hosted_data_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.hosted_data_policies
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON tess.hosted_data_policies TO datacube_app;
RESET ROLE;
