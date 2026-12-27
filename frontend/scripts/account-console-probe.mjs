// End-to-end proof (Node with the minimum DOM) of the account console (R5D): opens by the own address, loads the account,
// workspace Token report and the account roles by the fake server below, revokes a token (If-Match and Idempotency-Key),
// grants the account admin role, shows the server's refusal to Marketplace admin and sends feedback.
// Rounded by account-console-bodies.test.mjs. False server guard each request; nothing exits the machine.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/home?account=tokens'});
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'person-a@example.invalid', principal: {workspaceId: 'w', subjectId: 'person-a', tenantId: 'installation', groups: ['admin']}, logout() {}});

const calls = [], failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const etag = n => `"${String(n).repeat(64).slice(0, 64)}"`;
let tokens = [
  {id: '00000000-0000-4000-8000-000000000001', name: 'cli', subjectId: 'person-a', subjectKind: 'human', createdAt: '2026-11-01T10:00:00.000Z', expiresAt: '2026-12-01T10:00:00.000Z', scopes: [{family: 'dados', access: 'read'}], autoscope: null, revoked: false, revision: 1, etag: etag(1), lastUsedAt: '2026-11-02T09:00:00.000Z'},
  {id: '00000000-0000-4000-8000-000000000002', name: 'etl', subjectId: 'sp-1', subjectKind: 'service', createdAt: '2026-10-01T10:00:00.000Z', expiresAt: '2026-12-01T10:00:00.000Z', scopes: [{family: 'fundacao', access: 'write'}], autoscope: null, revoked: false, revision: 1, etag: etag(2), lastUsedAt: null},
];
let admins = [{subjectId: 'person-a', role: 'account_admin', grantedBy: 'installation-cli', grantedAt: '2026-11-01T00:00:00.000Z'}];
const roles = () => ({roles: [{role: 'account_admin', assignable: true, reason: null}, {role: 'marketplace_admin', assignable: true, reason: null}, {role: 'billing_admin', assignable: false, reason: 'This installation has no budget policies.'}], items: admins});
const users = [{id: 'person-a', displayName: 'Person A', email: 'person-a@example.invalid', active: true, workspaceAdmin: true, groups: ['admin'], etag: etag(3)}, {id: 'person-b', displayName: 'Person B', email: 'person-b@example.invalid', active: true, workspaceAdmin: false, groups: [], etag: etag(4)}];
const reply = (status, body, headers = {}) => ({ok: status < 400, status, headers: {get: name => headers[name.toLowerCase()] ?? null}, json: async () => body});
globalThis.fetch = async (path, init = {}) => {
  const method = init.method || 'GET', url = String(path).split('?')[0];
  calls.push({method, url, headers: init.headers || {}, body: init.body});
  if (url === '/auth/state') return reply(200, {authenticated: true, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40), profile: {email: 'person-a@example.invalid'}});
  if (method === 'GET' && url === '/v1/account') return reply(200, {accountId: 'installation', roles: ['account_admin']});
  if (method === 'GET' && url === '/v1/account/roles') return reply(200, roles());
  if (method === 'GET' && url === '/v1/installation') return reply(200, {installedAt: '2026-10-30T10:00:00.000Z', state: 'ready', storage: null, signInApps: []});
  if (method === 'GET' && url === '/v1/workspace-users') return reply(200, {items: users, nextCursor: null});
  if (method === 'GET' && url === '/v1/workspace-groups') return reply(200, {items: [{id: 'admin', name: 'admin', reserved: true, memberCount: 1, etag: etag(5)}], nextCursor: null});
  if (method === 'GET' && url === '/v1/service-principals') return reply(200, {items: [{id: 'sp-1', name: 'etl-bot', active: true, etag: etag(6)}], nextCursor: null});
  if (method === 'GET' && url === '/v1/workspace-tokens') return reply(200, {items: tokens, nextCursor: null});
  const revoke = /^\/v1\/workspace-tokens\/([0-9a-f-]+)$/.exec(url);
  if (method === 'DELETE' && revoke) { const token = tokens.find(x => x.id === revoke[1]); if (!token || init.headers['If-Match'] !== token.etag) return reply(412, {code: 'precondition_failed'}); tokens = tokens.filter(x => x !== token); return reply(200, {...token, revoked: true}); }
  const member = /^\/v1\/account\/roles\/([a-z_]+)\/members\/([^/]+)$/.exec(url);
  if (member && member[1] === 'billing_admin') return reply(422, {code: 'capability_unsupported', message: roles().roles.find(r => r.role === member[1])?.reason});
  if (member && method === 'PUT') { const row = {subjectId: member[2], role: member[1], grantedBy: 'person-a', grantedAt: '2026-11-02T12:00:00.000Z'}; admins = [...admins.filter(x => x.subjectId !== member[2] || x.role !== member[1]), row]; return reply(200, row); }
  if (member && method === 'DELETE') { if (member[1] === 'account_admin' && admins.filter(x => x.role === 'account_admin').length <= 1) return reply(409, {code: 'invalid_transition', message: 'An account needs at least one account admin. Make someone else an account admin first.'}); admins = admins.filter(x => x.subjectId !== member[2] || x.role !== member[1]); return reply(200, roles()); }
  if (method === 'POST' && url === '/v1/feedback') return reply(201, {id: 'feedback-1'});
  return reply(404, {code: 'not_found'});
};
const settle = () => new Promise(resolve => setTimeout(resolve, 30));
await (await import(base + 'real/auth.js')).initializeAuth();

await import(base + 'product/boot.js');
for (let i = 0; i < 20 && !(S.ui.accountDemo?.tokens); i++) await settle();
const {ACA, ACI} = await import(base + 'actions/account-demo.js');
const u = () => S.ui.accountDemo;

// Own address and workspace token report.
expect(S.ui.overlay?.type === 'accountDemo' && u()?.view === 'S05', `#/home?account=tokens did not open the Token report (${u()?.view})`);
expect(u()?.tokenScope === 'workspace' && u()?.tokens?.length === 2, 'the admin did not get the workspace tokens');
expect(u()?.account?.accountId === 'installation' && u()?.workspace?.accountId === 'installation', 'GET /v1/account was not loaded');

// Revoke: brand, confirm and the server receives If-Match from token and Idempotency-Key.
ACI.acTokenSelect({dataset: {value: '00000000-0000-4000-8000-000000000002'}, checked: true});
ACA.acTokenRevoke();
expect(u().modal === 'TR', 'Revoke did not ask for confirmation');
await ACA.acTokenRevokeConfirm(); await settle();
const del = calls.find(c => c.method === 'DELETE' && c.url.startsWith('/v1/workspace-tokens/'));
expect(del && del.headers['If-Match'] === etag(2) && /^[0-9a-f-]{36}$/.test(del.headers['Idempotency-Key'] || ''), 'the revoke did not send If-Match and Idempotency-Key');
expect(u().tokens.length === 1 && !u().tokens.some(x => x.subjectId === 'sp-1') && (u().tokenSelected || []).length === 0, 'the list was not reloaded after the revoke');

// Roles: Account admin and Marketplace admin for someone else (PUT without body); one role does not touch the other.
ACA.acNavigate({dataset: {value: 'I01'}}); for (let i = 0; i < 20 && !u().accountRoles; i++) await settle();
expect(u().accountRoles?.items?.length === 1, 'the account roles were not loaded in User management');
u().userId = 'person-b'; ACA.acNavigate({dataset: {value: 'I04'}}); await settle();
await ACA.acAccountRole({dataset: {value: 'person-b'}});
const put = calls.find(c => c.method === 'PUT' && c.url === '/v1/account/roles/account_admin/members/person-b');
expect(put && put.body === undefined && put.headers['Idempotency-Key'], 'granting Account admin did not PUT without a body and with an Idempotency-Key');
expect(u().accountRoles.items.some(x => x.subjectId === 'person-b') && !u().error, 'the new Account admin was not shown');
await ACA.acMarketplaceRole({dataset: {value: 'person-b'}});
expect(calls.some(c => c.method === 'PUT' && c.url === '/v1/account/roles/marketplace_admin/members/person-b'), 'granting Marketplace admin did not PUT');
expect(u().accountRoles.items.filter(x => x.subjectId === 'person-b').map(x => x.role).sort().join() === 'account_admin,marketplace_admin', 'granting Marketplace admin changed the other role');
await ACA.acMarketplaceRole({dataset: {value: 'person-b'}});
expect(u().accountRoles.items.filter(x => x.subjectId === 'person-b').map(x => x.role).join() === 'account_admin', 'removing Marketplace admin changed the other role');
admins = admins.filter(x => x.subjectId !== 'person-b'); u().accountRoles = roles();
await ACA.acAccountRole({dataset: {value: 'person-a'}});
expect(/at least one account admin/.test(u().error || ''), `the last-admin refusal from the server was not shown (${u().error})`);

// Send feedback: the text goes to POST /v1/feedback.
ACA.acFeedback({dataset: {a: 'acFeedback'}});
expect(u().modal === 'FB', 'Send feedback did not open the dialog');
document.querySelector('[data-ac-dialog] [name="feedback"]').value = 'The token report helps.';
await ACA.acFeedbackSend(); await settle();
const sent = calls.find(c => c.method === 'POST' && c.url === '/v1/feedback');
expect(sent && JSON.parse(sent.body).text === 'The token report helps.' && u().modal === null, 'the feedback was not sent');

// Page and address of the budget continue.
ACA.acPage({dataset: {value: 'next'}}); expect(u().page === 1, 'Next did not move the page');
ACA.acNavigate({dataset: {value: 'I05'}}); expect(u().page === 0, 'changing view did not reset the page');

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log(`account console probe ok (${calls.length} requests)`);
process.exit(0);
