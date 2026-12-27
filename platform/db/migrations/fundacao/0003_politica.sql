-- fundacao/0003: current policy rules (DAT-30).
-- The fundacao.policies table is immutable by version: revoking or changing a rule is publishing a new version of
-- the same policy_id (for example with expires_at in the past). The view below only delivers the latest version
-- of each policy_id, the only definition of "current rule" used by the policy decision and search.
-- security_invoker: the vision is dealt with the privileges and RLS of whom consults (datacube_app, by tenant), never with those of
-- the owner; without this the reading would pass through the owner and the policy by app.tenant_id would no longer be that of the caller.

SET LOCAL ROLE fundacao_owner;

CREATE VIEW fundacao.effective_policies WITH (security_invoker = true) AS
SELECT DISTINCT ON (tenant_id, workspace_id, policy_id)
       tenant_id, workspace_id, policy_id, policy_version, subject_kind, subject_id, resource_kind, resource_id,
       operations, allowed_columns, row_filter_digest, purpose, expires_at
  FROM fundacao.policies
 ORDER BY tenant_id, workspace_id, policy_id, policy_version DESC;

GRANT SELECT ON fundacao.effective_policies TO datacube_app;

RESET ROLE;
