-- DAT-79 (integration): admission started to require read+execut in the pool. Before no pool had this check, so every member
-- of workspace could run. To avoid breaking queries, ingestions, notebooks and jobs from those who already used the installation,
-- existing pools start to have Can use for the users group (even before effect); Can manage continues only from those who have the rule.
-- Impotent and editable later by the permission API (policy_id is not the owner's). New pools are born without this rule.
INSERT INTO fundacao.policies(tenant_id,workspace_id,policy_id,policy_version,subject_kind,subject_id,resource_kind,resource_id,operations)
 SELECT p.tenant_id,p.workspace_id,'users-use-pool-'||md5(p.pool_id),1,'group','users','compute_pool',p.pool_id,ARRAY['execute','read']
 FROM fundacao.compute_pools p
 WHERE NOT EXISTS (SELECT 1 FROM fundacao.policies x WHERE x.tenant_id=p.tenant_id AND x.workspace_id=p.workspace_id AND x.policy_id='users-use-pool-'||md5(p.pool_id));
