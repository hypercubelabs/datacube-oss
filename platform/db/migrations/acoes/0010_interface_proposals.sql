SET LOCAL ROLE acoes_owner;
CREATE TABLE acoes.interface_proposals (
 tenant_id fundacao.identifier NOT NULL,workspace_id fundacao.identifier NOT NULL,proposal_id fundacao.identifier NOT NULL,
 interface_ref jsonb NOT NULL, implementation_ref jsonb NOT NULL, binding_digest text NOT NULL CHECK(binding_digest ~ '^sha256:[a-f0-9]{64}$'),
 PRIMARY KEY(tenant_id,workspace_id,proposal_id),
 FOREIGN KEY(tenant_id,workspace_id,proposal_id) REFERENCES acoes.proposals(tenant_id,workspace_id,proposal_id)
);
ALTER TABLE acoes.interface_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.interface_proposals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON acoes.interface_proposals USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON acoes.interface_proposals TO datacube_app;
RESET ROLE;
