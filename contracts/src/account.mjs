// Account console (R5D, ACC-05): The account is the installation. The account administrator is the installation administrator
// (fundacao.installation_admins); nothing here duplicates this role. As in the reference (Account console › User management ›
// Roles), the account roles are Account admin, Marketplace admin and Billing admin; the server tells you which ones
// can be granted at this installation and, when they cannot, why.
import { arr, bool, en, id, int, nullable, obj, ref, str, time } from './common.mjs';
export const accountRoles = ['account_admin', 'marketplace_admin', 'billing_admin'];
const role = en(...accountRoles);
// Feature enablement (ACC, Account console › Settings › Feature enablement): Account switches. `available` says if the feature exists in this
// installation; which does not exist never turns on and brings the reason. `phase` is the preview phase (ACC-06, Previews tab); null = already stable resource.
export const accountFeaturePhases = ['public_preview', 'beta'];
export const accountFeatureKeys = ['personal_compute', 'web_terminal', 'admin_protection', 'partner_ai', 'predictive_optimization', 'volume_download', 'tess'];
const featureKey = en(...accountFeatureKeys);
export const workspaceStates = ['provisioning', 'active', 'failed', 'deleting'];
export const maxWorkspacesPerAccount = 50;
export const schemas = {
  // Who opens the console: the account identifier (the installation tenant) and the account papers that that person has.
  AccountSummary: obj({ accountId: id, roles: arr(role, 0, 3) }),
  AccountRoleDefinition: obj({ role, assignable: bool, reason: nullable(str(500)) }),
  AccountRoleAssignment: obj({ subjectId: id, role, grantedBy: str(128), grantedAt: time }),
  AccountRoleList: obj({ roles: arr(ref('AccountRoleDefinition'), 3, 3), items: arr(ref('AccountRoleAssignment'), 0, 1000) }),
  AccountFeature: obj({ key: featureKey, enabled: bool, available: bool, reason: nullable(str(300)), phase: nullable(en(...accountFeaturePhases)) }),
  AccountFeatures: obj({ revision: int(0), items: arr(ref('AccountFeature'), 7, 7), updatedBy: nullable(str(128)), updatedAt: nullable(time) }),
  AccountFeatureRequest: obj({ key: featureKey, enabled: bool }),
  AccountFeatureChange: obj({ revision: int(1), key: featureKey, enabled: bool, actor: str(128), at: time }),
  AccountFeatureHistory: obj({ items: arr(ref('AccountFeatureChange'), 0, 200) }),
  // Account Workspaces (DAT-248, ADR-28): Only registration metadata, never content. `member` tells if who asks has active membership in it.
  AccountWorkspace: obj({ workspaceId: id, name: str(200), state: en(...workspaceStates), revision: int(1), createdBy: str(128), createdAt: time, updatedAt: time, member: bool }),
  AccountWorkspaceList: obj({ items: arr(ref('AccountWorkspace'), 0, 50) }),
  AccountWorkspaceRequest: obj({ name: str(200) }),
  AccountWorkspaceAdmin: obj({ workspaceId: id, subjectId: id, groups: arr(str(128), 1, 100), revision: int(1) }),
};
const assignment = { subjectId: 'person-a', role: 'account_admin', grantedBy: 'installation-cli', grantedAt: '2026-11-02T12:00:00.000Z' };
const roles = [
  { role: 'account_admin', assignable: true, reason: null },
  { role: 'marketplace_admin', assignable: true, reason: null },
  { role: 'billing_admin', assignable: false, reason: 'This installation has no budget policies.' },
];
const workspace = { workspaceId: 'ws-vendas', name: 'Vendas', state: 'active', revision: 2, createdBy: 'person-a', createdAt: '2026-11-09T12:00:00.000Z', updatedAt: '2026-11-09T12:00:00.000Z', member: false };
const workspaceAdmin = { workspaceId: 'ws-vendas', subjectId: 'person-a', groups: ['admin', 'users'], revision: 1 };
const feature = { key: 'tess', enabled: true, available: true, reason: null, phase: 'beta' };
const change = { revision: 1, key: 'tess', enabled: false, actor: 'person-a', at: '2026-11-09T12:00:00.000Z' };
export const examples = {
  AccountFeature: feature,
  AccountFeatures: { revision: 1, items: accountFeatureKeys.map(key => key === 'tess' ? { ...feature, enabled: false } : { key, enabled: false, available: false, reason: 'Not available in this installation', phase: key === 'partner_ai' ? 'public_preview' : null }), updatedBy: 'person-a', updatedAt: '2026-11-09T12:00:00.000Z' },
  AccountFeatureRequest: { key: 'tess', enabled: false },
  AccountFeatureChange: change,
  AccountFeatureHistory: { items: [change] },
  AccountWorkspace: workspace,
  AccountWorkspaceList: { items: [workspace] },
  AccountWorkspaceRequest: { name: 'Vendas' },
  AccountWorkspaceAdmin: workspaceAdmin,
  AccountSummary: { accountId: 'installation', roles: ['account_admin'] },
  AccountRoleDefinition: roles[0],
  AccountRoleAssignment: assignment,
  AccountRoleList: { roles, items: [assignment] },
};
export const rejected = [
  ...Object.keys(schemas).map(schema => ({ name: schema + ' recusa objeto vazio', schema, data: {} })),
  { name: 'AccountFeatureRequest recusa recurso desconhecido', schema: 'AccountFeatureRequest', data: { key: 'cloud_region', enabled: true } },
  { name: 'AccountWorkspaceRequest recusa nome vazio', schema: 'AccountWorkspaceRequest', data: { name: '' } },
  { name: 'AccountWorkspaceRequest recusa campo extra', schema: 'AccountWorkspaceRequest', data: { name: 'Vendas', workspaceId: 'ws-x' } },
  { name: 'AccountWorkspace recusa estado desconhecido', schema: 'AccountWorkspace', data: { ...workspace, state: 'archived' } },
  { name: 'AccountRoleAssignment recusa papel desconhecido', schema: 'AccountRoleAssignment', data: { ...assignment, role: 'workspace_admin' } },
];
export const endpoints = [
  ['get', '/v1/account', 'fundacao', 'AccountSummary'],
  ['get', '/v1/account/roles', 'fundacao', 'AccountRoleList'],
  ['put', '/v1/account/roles/{role}/members/{subjectId}', 'fundacao', 'AccountRoleAssignment'],
  ['delete', '/v1/account/roles/{role}/members/{subjectId}', 'fundacao', 'AccountRoleList'],
  ['get', '/v1/account/features', 'fundacao', 'AccountFeatures'],
  ['put', '/v1/account/features', 'fundacao', 'AccountFeatures', 'AccountFeatureRequest'],
  ['get', '/v1/account/features/history', 'fundacao', 'AccountFeatureHistory'],
  ['get', '/v1/account/workspaces', 'fundacao', 'AccountWorkspaceList'],
  ['post', '/v1/account/workspaces', 'fundacao', 'AccountWorkspace', 'AccountWorkspaceRequest'],
  ['get', '/v1/account/workspaces/{id}', 'fundacao', 'AccountWorkspace'],
  ['patch', '/v1/account/workspaces/{id}', 'fundacao', 'AccountWorkspace', 'AccountWorkspaceRequest'],
  ['put', '/v1/account/workspaces/{id}/admins/{subjectId}', 'fundacao', 'AccountWorkspaceAdmin'],
  ['delete', '/v1/account/workspaces/{id}', 'fundacao'],
];
export function decorateOperation(method, path, operation) {
  if (path !== '/v1/account' && !path.startsWith('/v1/account/')) return;
  if (path.startsWith('/v1/account/workspaces')) {
    operation.description = method === 'get'
      ? 'Only the installation administrator (Account admin), with the session itself. Account workspaces registry metadata (never content) and whether who asks is a member of each one.'
      : method === 'post'
        ? 'Only Account admin, with the session itself. Creates a new workspace in the account (ws-<slug> id immutable, single name, up to 50 per account) and provides it in the same transaction. Required Idempotency-Key. Workspace is born without administrator: who creates only enters if assigned (PUT .../admins/{subjectId}). 201 with ETag and Location.'
        : method === 'patch'
          ? 'Only Account admin. Renames workspace (also the name in workspace_settings). If-Match (ETag = revision) and Idempotency-Key mandatory; old revision gives 409.'
          : method === 'delete'
            ? 'Only Account admin, with the session itself ( API token and delegation: 403). Delete a workspace VAZIO: only what the provisioning and assignment of administrator create (recording, settings, admin/users groups, memberships, default policies, system folders, workspace catalog with schema default and its binding), as well as recent, bookmarks and search index. If-Match (ETag = revision) and Idempotency-Key required. Account audit stays; sessions with this active workspace fall to default; the same name can be recreated. 409 `revision_conflict` (old revision), `workspace_default` (workspace default is not excluded), `workspace_last` (last active account workspace) or `workspace_not_empty` (details list up to 20 `<schema.tabela>` tables with has_rows Reason).'
            : 'Only Account admin. Assigns the administrator of workspace (membership admin and group users). Atribuir-se itself is allowed and is audited (account.workspace.assign_admin). Idempotency-Key mandatory.';
    operation.parameters = (operation.parameters ?? []).filter(p => !['#/components/parameters/IfMatch', '#/components/parameters/IdempotencyKey'].includes(p.$ref));
    if (method !== 'get') operation.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    if (method === 'patch' || method === 'delete') operation.parameters.push({ $ref: '#/components/parameters/IfMatch' });
    if (method === 'post' && operation.responses?.['201']) operation.responses['201'].headers = { ...operation.responses['201'].headers, Location: { description: 'URI of the created workspace.', schema: { type: 'string', format: 'uri-reference' } } };
    if (method === 'delete' && operation.responses?.['204']) operation.responses['204'] = { description: 'Empty workspace deleted (account.workspace.delete audit). The same Idempotency-Key returns 204 again; nonexistent workspace is 404.' };
    return;
  }
  if (path.startsWith('/v1/account/features')) {
    operation.description = method === 'put'
      ? 'Only the installation administrator (Account admin), with the session itself; the others receive 403. Connect or unplug an account resource; feature that does not exist in this installation refusal (422). Requires If-Match (ETag = revision) and Idempotency-Key; old revision gives 409. Every change enters the history and audit.'
      : path.endsWith('/history')
        ? 'Only the installation administrator: who changed which switch and when.'
        : 'Anyone in the installation with their own session: the account switches and the review ETag. Screens and routes read from here to find out what is on.';
    operation.parameters = (operation.parameters ?? []).filter(p => !['#/components/parameters/IfMatch', '#/components/parameters/IdempotencyKey'].includes(p.$ref));
    if (method === 'put') operation.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    return;
  }
  operation.description = path === '/v1/account'
    ? 'Any person on the facility, with his own session (without token or delegation): his account and account papers.'
    : 'Only the administrator of the installation (Account admin), with the session itself; the others receive 403. Account admin is the role of fundacao.installation_admins; the last active administrator cannot be removed (409). Each change is audited.';
  operation.parameters = (operation.parameters ?? []).filter(p => !['#/components/parameters/IfMatch', '#/components/parameters/IdempotencyKey'].includes(p.$ref));
  if (method !== 'get') operation.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
}
