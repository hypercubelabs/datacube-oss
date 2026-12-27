import { arr, bool, id, int, nullable, obj, ref, str, time, uri } from './common.mjs';
const etag = { type: 'string', pattern: '^"[a-f0-9]{64}"$' };
const email = { type: 'string', format: 'email', maxLength: 254 };
export const schemas = {
  // mfaEnabled (DAT-272): According to local account factor, such as the MFA status of the reference user list; null when the account
  // is not local (the identity provider takes care of MFA). Optional for old customers.
  WorkspaceUser: obj({ id, email: nullable(email), displayName: str(254), active: bool, workspaceAdmin: bool, groups: arr(id), revision: int(1), etag, mfaEnabled: nullable(bool) }, ['mfaEnabled']),
  WorkspaceUserChange: { ...obj({ active: bool, workspaceAdmin: bool }, ['active','workspaceAdmin']), minProperties: 1 },
  WorkspaceUserPage: obj({ items: arr(ref('WorkspaceUser'),0,100), nextCursor: nullable(str(2048)) }),
  WorkspaceGroup: obj({ id, name: str(128), reserved: bool, createdBy: id, memberCount: int(), revision: int(1), etag, deleted: bool }),
  WorkspaceGroupCreate: obj({ name: { ...str(128), pattern: '^[^\\u0000-\\u001f\\u007f]+$' } }),
  WorkspaceGroupPage: obj({ items: arr(ref('WorkspaceGroup'),0,100), nextCursor: nullable(str(2048)) }),
  WorkspaceGroupDetail: obj({ group: ref('WorkspaceGroup'), members: arr(ref('WorkspaceUser'),0,100), nextCursor: nullable(str(2048)) }),
  WorkspaceInvitationCreate: obj({ email, expiresInHours: int(1,168), workspaceAdmin: bool }, ['expiresInHours','workspaceAdmin']),
  WorkspaceInvitation: obj({ id, email, expiresAt: time, workspaceAdmin: bool, createdBy: id, revision: int(1), etag, registrationUrl: uri }),
  // Invitation pending in the user list (without link: it is a unique use credentials and only comes out in creation).
  WorkspaceInvitationSummary: obj({ id, email, expiresAt: time, workspaceAdmin: bool, createdBy: id, revision: int(1), etag }),
  WorkspaceInvitationPage: obj({ items: arr(ref('WorkspaceInvitationSummary'),0,100), nextCursor: nullable(str(2048)) }),
  // SET-12: Temporary access of Hypercube Labs support. Standard read-only level (users group); admin only if admin scores. Deadline from 1 to 7 days.
  WorkspaceSupportAccessEnable: obj({ email, durationDays: int(1,7), workspaceAdmin: bool }, ['workspaceAdmin']),
  WorkspaceSupportAccess: obj({ enabled: bool, email: nullable(email), workspaceAdmin: bool, registered: bool, grantedBy: nullable(id), grantedAt: nullable(time), expiresAt: nullable(time) }),
  // The registration link is a unique use credentials: it only comes out here when calling (nil when the person already has account and only received access again).
  WorkspaceSupportAccessGrant: obj({ enabled: bool, email: nullable(email), workspaceAdmin: bool, registered: bool, grantedBy: nullable(id), grantedAt: nullable(time), expiresAt: nullable(time), registrationUrl: nullable(uri) }),
};
const user = { id: 'subject-a', email: 'person@example.invalid', displayName: 'person@example.invalid', active: true, workspaceAdmin: false, groups: ['users'], revision: 1, etag: '"'+'a'.repeat(64)+'"' };
const group = { id: 'group-a', name: 'Analistas', reserved: false, createdBy: 'admin-a', memberCount: 0, revision: 1, etag: user.etag, deleted: false };
export const examples = { WorkspaceUser:user, WorkspaceUserChange:{active:false}, WorkspaceUserPage:{items:[user],nextCursor:null}, WorkspaceGroup:group, WorkspaceGroupCreate:{name:'Analistas'}, WorkspaceGroupPage:{items:[group],nextCursor:null}, WorkspaceGroupDetail:{group,members:[],nextCursor:null}, WorkspaceInvitationCreate:{email:'person@example.invalid',expiresInHours:24,workspaceAdmin:false}, WorkspaceInvitation:{id:'invite-a',email:'person@example.invalid',expiresAt:'2099-01-01T00:00:00.000Z',workspaceAdmin:false,createdBy:'admin-a',revision:1,etag:user.etag,registrationUrl:'http://127.0.0.1:8470/#setup=synthetic-example-not-a-token'}, WorkspaceInvitationSummary:{id:'invite-a',email:'person@example.invalid',expiresAt:'2099-01-01T00:00:00.000Z',workspaceAdmin:false,createdBy:'admin-a',revision:1,etag:user.etag}, WorkspaceSupportAccessEnable:{email:'support@example.invalid',durationDays:3,workspaceAdmin:false}, WorkspaceSupportAccess:{enabled:true,email:'support@example.invalid',workspaceAdmin:false,registered:false,grantedBy:'admin-a',grantedAt:'2099-01-01T00:00:00.000Z',expiresAt:'2099-01-04T00:00:00.000Z'}, WorkspaceSupportAccessGrant:{enabled:true,email:'support@example.invalid',workspaceAdmin:false,registered:false,grantedBy:'admin-a',grantedAt:'2099-01-01T00:00:00.000Z',expiresAt:'2099-01-04T00:00:00.000Z',registrationUrl:'http://127.0.0.1:8470/#setup=synthetic-example-not-a-token'}, WorkspaceInvitationPage:{items:[{id:'invite-a',email:'person@example.invalid',expiresAt:'2099-01-01T00:00:00.000Z',workspaceAdmin:false,createdBy:'admin-a',revision:1,etag:user.etag}],nextCursor:null} };
export const rejected = Object.keys(schemas).map(schema => ({ name: schema+' recusa objeto vazio', schema, data: {} }));
export const endpoints = [
 ['get','/v1/workspace-users','fundacao','WorkspaceUserPage'],
 ['patch','/v1/workspace-users/{id}','fundacao','WorkspaceUser','WorkspaceUserChange'],
 // Reset of MFA from someone else by the administrator (local account), with audit: it comes back in only with password and registration again.
 ['delete','/v1/workspace-users/{id}/mfa','fundacao','WorkspaceUser'],
 ['get','/v1/workspace-invitations','fundacao','WorkspaceInvitationPage'],
 ['post','/v1/workspace-invitations','fundacao','WorkspaceInvitation','WorkspaceInvitationCreate'],
 // SET-12 (Settings > Advanced): Connects, reads and shuts down the temporary access to the support. Only human admin; the registration link leaves only when you connect.
 ['get','/v1/workspace-support-access','fundacao','WorkspaceSupportAccess'],
 ['post','/v1/workspace-support-access','fundacao','WorkspaceSupportAccessGrant','WorkspaceSupportAccessEnable'],
 ['delete','/v1/workspace-support-access','fundacao','WorkspaceSupportAccess'],
 ['get','/v1/workspace-groups','fundacao','WorkspaceGroupPage'],
 ['post','/v1/workspace-groups','fundacao','WorkspaceGroup','WorkspaceGroupCreate'],
 ['get','/v1/workspace-groups/{id}','fundacao','WorkspaceGroupDetail'],
 ['delete','/v1/workspace-groups/{id}','fundacao','WorkspaceGroup'],
 ['put','/v1/workspace-groups/{id}/members/{subjectId}','fundacao','WorkspaceGroup'],
 ['delete','/v1/workspace-groups/{id}/members/{subjectId}','fundacao','WorkspaceGroup'],
];
export function decorateOperation(method,path,operation) {
 if (path === '/v1/workspace-support-access') {
  operation.description = 'Active human Admin and workspace-identity policy; reread membership in transaction. Connects with e-mail, 1 to 7 days and level (only read by default): creates the product invitation and concession with deadline. Off and win alone: the support person\'s membership and pending invitation cease to be valid on time. All audited; the registration link only leaves when calling and never gets on track.';
  operation.parameters = (operation.parameters ?? []).filter(p => !['#/components/parameters/Cursor','#/components/parameters/Limit','#/components/parameters/IfMatch','#/components/parameters/IdempotencyKey'].includes(p.$ref));
  if (method !== 'get') operation.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
  return;
 }
 if (!path.startsWith('/v1/workspace-users') && !path.startsWith('/v1/workspace-groups') && path !== '/v1/workspace-invitations') return;
 operation.description = 'Active human Admin and workspace-identity policy; reread membership in transaction. No leitura:404. Invitations only on local workspace supported by BrowserAuth. Token does not appear in audit.';
 operation.parameters = (operation.parameters ?? []).filter(p => !['#/components/parameters/Cursor','#/components/parameters/Limit','#/components/parameters/IfMatch','#/components/parameters/IdempotencyKey'].includes(p.$ref));
 if (method !== 'get') operation.parameters.push({$ref:'#/components/parameters/IdempotencyKey'});
 if (['patch','put','delete'].includes(method)) operation.parameters.push({$ref:'#/components/parameters/IfMatch'});
 if (path === '/v1/workspace-users/{id}/mfa') operation.description = 'Human workspace administrator only (navigator session; API token does not serve). The account itself does not: turns off in Manage MFA with a code. No active factor: 409. Deletes the factor, recovery codes and tokens marked as checked; records identity.user.mfa.reset in the audit.';
 if (method === 'get') operation.parameters.push({$ref:'#/components/parameters/Cursor'},{in:'query',name:'limit',schema:{type:'integer',minimum:1,maximum:100,default:100}},{in:'query',name:'q',schema:{type:'string',maxLength:128}});

}
