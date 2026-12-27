import { arr, bool, en, id, nullable, obj, ref, str } from './common.mjs';

export const permissionKinds = ['metric_view', 'file', 'notebook', 'query', 'query_snippet', 'hosted_app', 'lakebase_project', 'secret_scope', 'clean_room', 'app', 'alert', 'folder', 'dataset', 'schema', 'catalog', 'volume', 'compute_pool', 'tess_agent', 'notification_destination', 'job', 'pipeline', 'service_principal', 'function', 'governed_tag', 'governed_tags', 'object-type', 'exploration', 'discover', 'skill', 'mcp_service', 'model_service'];
export const permissionLevels = ['view', 'monitor', 'use', 'run', 'edit', 'manage', 'SELECT', 'MODIFY', 'ALL PRIVILEGES', 'READ VOLUME', 'WRITE VOLUME', 'CREATE VOLUME', 'EXECUTE', 'APPLY TAG', 'MANAGE', 'ASSIGN', 'CREATE', 'CREATE FUNCTION', 'USE CATALOG', 'USE SCHEMA', 'CREATE TABLE', 'BROWSE', 'MODIFY CLEAN ROOM', 'EXECUTE CLEAN ROOM TASK', 'READ METADATA'];
export const permissions = {
  PermissionPrincipal: obj({ kind: en('human', 'service', 'group'), id, displayName: str(254) }),
  PermissionGrant: obj({ policyId: id, principal: ref('PermissionPrincipal'), level: nullable(en(...permissionLevels)),
    operations: arr(id, 1, 20), allowedColumns: arr(id, 0, 10000), rowFilterDigest: nullable(str(71)), purpose: nullable(str(200)),
    inheritedFrom: nullable(obj({ kind: id, id: nullable(id) })), owner: bool, editable: bool }),
  ItemPermissions: obj({ kind: en(...permissionKinds), id, ownerSubjectId: nullable(id), etag: str(80), grants: arr(ref('PermissionGrant'), 0, 10000) }),
  PermissionsRequest: obj({ changes: arr(obj({ principal: obj({ kind: en('human', 'group', 'service'), id }), level: nullable(en(...permissionLevels)), policyId: id }, ['policyId']), 1, 100) }),
  PrincipalPage: obj({ items: arr(ref('PermissionPrincipal'), 0, 100), truncated: bool }),
};
