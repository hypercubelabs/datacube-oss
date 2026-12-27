// Focal check: the bodies of Identity and access match the v1 schemas (WorkspaceUserChange, WorkspaceGroupCreate,
// WorkspaceInvitationCreate) and the answers the screen reads match theirs (WorkspaceUser, WorkspaceGroup, WorkspaceInvitation).
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {userChange, groupCreate, invitationCreate, identityError} from '../src/services/identity-api.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const ok = (name, body) => assert.ok(check(name)(body), JSON.stringify(check(name).errors));
const etag = '"' + 'a'.repeat(64) + '"';

test('changing a user sends only active and workspaceAdmin, as WorkspaceUserChange', () => {
  ok('WorkspaceUserChange', userChange({active:false}));
  ok('WorkspaceUserChange', userChange({workspaceAdmin:true, active:true}));
  assert.deepEqual(userChange({workspaceAdmin:false, other:1}), {workspaceAdmin:false});
  assert.throws(() => userChange({}));
});
test('creating a group sends a trimmed name, as WorkspaceGroupCreate', () => {
  assert.deepEqual(groupCreate('  analistas '), {name:'analistas'});
  ok('WorkspaceGroupCreate', groupCreate('analistas'));
  assert.throws(() => groupCreate('   '));
  assert.throws(() => groupCreate('x'.repeat(129)));
  assert.throws(() => groupCreate('a\u0001b'));
});
test('inviting sends the e-mail, the admin flag only when set and the lifetime, as WorkspaceInvitationCreate', () => {
  const body = invitationCreate({email:'teste-@exemplo.com', workspaceAdmin:false, expiresInHours:72});
  assert.deepEqual(body, {email:'teste-@exemplo.com', expiresInHours:72});
  ok('WorkspaceInvitationCreate', body);
  ok('WorkspaceInvitationCreate', invitationCreate({email:'a@b.co', workspaceAdmin:true, expiresInHours:168}));
  assert.throws(() => invitationCreate({email:'sem-arroba'}));
  assert.throws(() => invitationCreate({email:'a@b.co', expiresInHours:0}));
  assert.throws(() => invitationCreate({email:'a@b.co', expiresInHours:169}));
});
test('what the screen reads matches the schemas', () => {
  const user = {id:'sub-1', email:'a@b.co', displayName:'a@b.co', active:true, workspaceAdmin:true, groups:['admin', 'users'], revision:2, etag};
  ok('WorkspaceUser', user);
  ok('WorkspaceUserPage', {items:[user], nextCursor:null});
  const group = {id:'admin', name:'admin', reserved:true, createdBy:'system-installer', memberCount:1, revision:1, etag, deleted:false};
  ok('WorkspaceGroup', group);
  ok('WorkspaceGroupDetail', {group, members:[user], nextCursor:null});
  ok('WorkspaceInvitation', {id:'inv-1', email:'a@b.co', expiresAt:'2026-10-27T00:00:00.000Z', workspaceAdmin:false, createdBy:'sub-1', revision:1, etag, registrationUrl:'http://127.0.0.1:8470/#invite=abc'});
  // The user list shows the unused invitations (GET /v1/workspace-invitations), without the link, which only appears when you create.
  const pending = {id:'inv-2', email:'c@d.co', expiresAt:'2026-10-27T00:00:00.000Z', workspaceAdmin:false, createdBy:'sub-1', revision:1, etag};
  ok('WorkspaceInvitationSummary', pending);
  ok('WorkspaceInvitationPage', {items:[pending], nextCursor:null});
  assert.equal(check('WorkspaceInvitationSummary')({...pending, registrationUrl:'http://127.0.0.1:8470/#setup=abc'}), false);
});
test('refusals are explained in words', () => {
  assert.match(identityError({status:403}).message, /admins/);
  assert.match(identityError({status:409, code:'invalid_transition'}).message, /last workspace admin/);
  assert.match(identityError({status:412}).message, /changed/);
});

// DAT-272: MFA status in the user list and another person's MFA reset by the administrator.
test('MFA: the list shows the status, reset appears only to another person with MFA and sends DELETE with the read ethag', () => {
  for (const mfaEnabled of [true, false, null]) ok('WorkspaceUser', {id:'sub-1', email:'a@b.co', displayName:'a@b.co', active:true, workspaceAdmin:false, groups:['users'], revision:1, etag, mfaEnabled});
  assert.equal(check('WorkspaceUser')({id:'sub-1', email:'a@b.co', displayName:'a@b.co', active:true, workspaceAdmin:false, groups:['users'], revision:1, etag, mfaEnabled:'yes'}), false);
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import {installDom} from './scripts/loader/dom-stub.mjs';
    installDom({hash: '#/settings'});
    const {sessionInfo} = await import('./src/core/session-info.js');
    sessionInfo.set({email: 'ana@b.co', principal: {workspaceId: 'w', subjectId: 'ana', tenantId: 't'}, logout() {}});
    const {identityContent, identityDialog} = await import('./src/components/identity.js');
    const etag = '"' + 'a'.repeat(64) + '"';
    const user = (id, mfaEnabled) => ({id, email: id + '@b.co', displayName: id + '@b.co', active: true, workspaceAdmin: id === 'ana', groups: ['users'], revision: 1, etag, mfaEnabled});
    const users = [user('ana', true), user('bia', true), user('caio', false), user('ext', null)];
    const html = identityContent({status: 'ready', view: 'users', admin: true, users, groups: [], invitations: [], query: ''});
    assert.ok(html.includes('<th>MFA</th>'));
    const row = id => html.split('<tr>').find(part => part.includes('<strong>' + id + '@b.co'));
    assert.match(row('bia'), /Enabled/); assert.match(row('caio'), /Not enabled/); assert.match(row('ext'), /identity-muted">—/);
    assert.match(row('bia'), /data-a="identityMfaResetAsk" data-id="bia"/);
    for (const id of ['ana', 'caio', 'ext']) assert.doesNotMatch(row(id), /identityMfaResetAsk/, id);
    assert.doesNotMatch(identityContent({status: 'ready', view: 'users', admin: false, users, groups: [], invitations: [], query: ''}), /identityMfaResetAsk/);
    const dialog = identityDialog({kind: 'resetMfa', id: 'bia', name: 'bia@b.co'});
    assert.ok(dialog.includes('Reset multi-factor authentication for bia@b.co? Their authenticator app')); assert.match(dialog, /data-a="identityMfaReset"/);
    const calls = [];
    globalThis.fetch = async (path, options = {}) => {
      if (path === '/auth/state') return {ok: true, status: 200, headers: {get: () => null}, json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
      calls.push({path, method: options.method, headers: options.headers});
      const status = calls.length === 1 ? 200 : calls.length === 2 ? 409 : 403;
      const body = status === 200 ? {...user('bia', false), revision: 2} : {code: status === 409 ? 'invalid_transition' : 'forbidden'};
      return {ok: status < 400, status, headers: {get: name => name.toLowerCase() === 'content-type' ? 'application/json' : null}, json: async () => body, text: async () => JSON.stringify(body)};
    };
    await (await import('./src/real/auth.js')).initializeAuth();
    const {identityApi} = await import('./src/services/identity-api.js');
    const done = await identityApi.resetMfa(users[1]);
    assert.equal(done.mfaEnabled, false);
    assert.equal(calls[0].path, '/v1/workspace-users/bia/mfa'); assert.equal(calls[0].method, 'DELETE'); assert.equal(calls[0].headers['If-Match'], etag);
    assert.ok(calls[0].headers['Idempotency-Key']);
    await assert.rejects(identityApi.resetMfa(users[1]), /no longer has multi-factor/);
    await assert.rejects(identityApi.resetMfa(users[0]), /cannot reset your own/);
  `], {encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
