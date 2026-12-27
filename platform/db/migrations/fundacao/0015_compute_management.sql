-- DAT-79: Administrative metadata, without duplicate registration or ACL. FORCE RLS existing remains.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.compute_pools
  ADD COLUMN name text CHECK(length(name) BETWEEN 1 AND 256),
  ADD COLUMN created_by fundacao.identifier,
  ADD COLUMN created_by_kind text CHECK(created_by_kind IN ('human','service')),
  ADD COLUMN auto_stop_minutes integer NOT NULL DEFAULT 0 CHECK(auto_stop_minutes BETWEEN 0 AND 10080),
  ADD COLUMN started_at timestamptz,
  ADD COLUMN stopped_reason text CHECK(stopped_reason IN ('manual','auto_stop')),
  ADD COLUMN deleted_at timestamptz;
GRANT UPDATE(name,auto_stop_minutes,started_at,stopped_reason,deleted_at) ON fundacao.compute_pools TO datacube_app;
RESET ROLE;
-- Migration performed by the migration runner: recovers only actual registered authorship.
UPDATE fundacao.compute_pools p SET name=p.pool_id, started_at=CASE WHEN p.state='ready' THEN p.created_at END,
 created_by=(SELECT a.subject_id FROM fundacao.audit a WHERE a.tenant_id=p.tenant_id AND a.workspace_id=p.workspace_id
 AND a.resource_kind='compute_pool' AND a.resource_id=p.pool_id AND a.operation='compute_pool.register' AND a.decision='allowed'
 ORDER BY a.occurred_at,a.audit_id LIMIT 1);
UPDATE fundacao.compute_pools p SET created_by_kind=(SELECT min(m.subject_kind) FROM fundacao.memberships m
 WHERE m.tenant_id=p.tenant_id AND m.workspace_id=p.workspace_id AND m.subject_id=p.created_by
 HAVING count(DISTINCT m.subject_kind)=1);
-- Without proven type, authorship remains visible but neither identity nor grant.
INSERT INTO fundacao.policies(tenant_id,workspace_id,policy_id,policy_version,subject_kind,subject_id,resource_kind,resource_id,operations)
 SELECT tenant_id,workspace_id,'owner-read-pool-'||md5(pool_id),1,created_by_kind,created_by,'compute_pool',pool_id,ARRAY['read']
 FROM fundacao.compute_pools WHERE created_by IS NOT NULL AND created_by_kind IS NOT NULL;
