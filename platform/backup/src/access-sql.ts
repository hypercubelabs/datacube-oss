// Export the current access state with the deletion ledger (DAT-324). Keep this file free of imports, like snapshots-sql.ts.
// The distribution test compares this query with ACCESS_SQL in distribution/compose/config/backup-tool.sh.
// Only active grants are included. The export contains identifiers, policy versions and hashes of revoked sessions, never secrets.
// Reading rows as jsonb and tolerating missing tables (null) lets the tool run against databases before migration.
export const accessSql = `CREATE OR REPLACE FUNCTION pg_temp.access_live(rel text, live text, fields text[]) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE result jsonb;
BEGIN
  IF to_regclass(rel) IS NULL THEN RETURN NULL; END IF;
  EXECUTE format('SELECT coalesce(jsonb_agg((SELECT jsonb_object_agg(k, s.j->k) FROM unnest($1) k)), ''[]'') FROM (SELECT to_jsonb(t) AS j FROM %s t) s WHERE %s', to_regclass(rel), live) INTO result USING fields;
  RETURN result;
END $f$;
SELECT jsonb_build_object('version', 1,
  'memberships', pg_temp.access_live('fundacao.memberships', $$j->>'state' = 'active'$$, ARRAY['tenant_id','workspace_id','subject_id','groups','expires_at']),
  'policies', pg_temp.access_live('fundacao.effective_policies', $$(j->>'policy_version')::int > 1$$, ARRAY['tenant_id','workspace_id','policy_id','policy_version','subject_kind','subject_id','resource_kind','resource_id','operations','allowed_columns','row_filter_digest','purpose','expires_at']),
  'revocations', pg_temp.access_live('fundacao.revocations', $$(j->>'expires_at')::timestamptz > now()$$, ARRAY['tenant_id','kind','reference_hash','subject_id','reason','revoked_at','expires_at']),
  'installationAdmins', pg_temp.access_live('fundacao.installation_admins', $$j->>'revoked_at' IS NULL$$, ARRAY['tenant_id','subject_id']),
  'marketplaceAdmins', pg_temp.access_live('fundacao.marketplace_admins', $$j->>'revoked_at' IS NULL$$, ARRAY['tenant_id','subject_id']),
  'invitations', pg_temp.access_live('fundacao.workspace_invitations', $$j->>'consumed_at' IS NULL AND (j->>'expires_at')::timestamptz > now()$$, ARRAY['tenant_id','workspace_id','invitation_id']),
  'bootstrapTokens', pg_temp.access_live('fundacao.bootstrap_tokens', $$j->>'used_at' IS NULL$$, ARRAY['tenant_id','token_id']),
  'credentials', pg_temp.access_live('aplicacoes.credentials', $$j->>'revoked_at' IS NULL$$, ARRAY['tenant_id','credential_id']),
  'groupNesting', pg_temp.access_live('dados.group_nesting', 'true', ARRAY['tenant_id','workspace_id','parent_group','child_group']),
  'markingMembers', pg_temp.access_live('dados.marking_members', 'true', ARRAY['tenant_id','workspace_id','marking_id','principal_kind','principal_id','role']),
  'grantPolicies', pg_temp.access_live('dados.data_policies', $$j->>'deleted_at' IS NULL AND j->'definition'->>'type' = 'grant'$$, ARRAY['tenant_id','workspace_id','policy_id','revision']),
  'shareRecipients', pg_temp.access_live('dados.open_share_recipients', $$j->>'revoked_at' IS NULL$$, ARRAY['tenant_id','workspace_id','recipient_id']),
  'shareActivations', pg_temp.access_live('dados.open_share_recipient_activations', $$j->>'state' = 'unused'$$, ARRAY['tenant_id','workspace_id','activation_id']),
  'shareAssignments', pg_temp.access_live('dados.open_share_assignments', $$(j->>'active')::boolean$$, ARRAY['tenant_id','workspace_id','share_id','recipient_id']),
  'shareGrants', pg_temp.access_live('dados.open_share_grants', $$(j->>'active')::boolean$$, ARRAY['tenant_id','policy_workspace_id','policy_id']),
  'shareBindings', pg_temp.access_live('dados.open_share_catalog_bindings', $$(j->>'active')::boolean$$, ARRAY['tenant_id','workspace_id','share_id','recipient_id','catalog_id']),
  'marketplaceAccess', pg_temp.access_live('dados.marketplace_access', $$j->>'status' IN ('Installed', 'Removed')$$, ARRAY['tenant_id','workspace_id','access_id','status'])
)::text AS access`;
