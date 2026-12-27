// Settings › Workspace admin (DAT-272): options saved on the server and respected by the rest of the system. Disposable PostgreSQL and IdP test.
// Label and formats read by every member in the session; default catalogue checked; definite deletion of workspace bin with audit;
// Personal Access Tokens off or limited by group; administrator sees and revokes tokens from everyone; detailed audit only with the option on.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { recordVerbose } from '../../../settings/src/service.ts';
import { dat100World, A, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';

let w: Dat100World;
const workspace = { name: 'Acervo', defaultTimezone: 'America/Sao_Paulo', queryLimits: { timeoutSeconds: 300, maxRows: 10000 }, trashRetentionDays: 30, creationPermissions: {} };
before(async () => {
  w = await dat100World();
  await w.app.withTenant(A, async s => {
    const ctx = adminContext(A, WS);
    await publishPolicy(s, ctx, { policyId: 'admin-project', workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind: 'project', id: WS }, operations: ['read', 'write'] });
    await publishPolicy(s, ctx, { policyId: 'admin-identity', workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind: 'workspace-identity' }, operations: ['read', 'write'] });
  });
});
after(async () => w?.close());

async function settings() { const r = await w.call('GET', '/v1/workspace-settings', undefined, 'admin'); assert.equal(r.statusCode, 200, r.body); return r; }
async function put(body: Record<string, unknown>, who = 'admin') { const current = await settings(); return w.call('PUT', '/v1/workspace-settings', body, who, { 'if-match': current.headers.etag as string }); }
const audits = async (operation: string) => (await w.db.admin.query('SELECT decision FROM fundacao.audit WHERE tenant_id=$1 AND operation=$2 ORDER BY occurred_at', [A, operation])).rows.map(r => r.decision);

test('workspace options: patterns, recording, old client does not delete, catalogue and nonexistent group refused, session shows to every member', async () => {
  const first = (await settings()).json();
  assert.deepEqual({ label: first.label, dateFormat: first.dateFormat, timeFormat: first.timeFormat, defaultCatalog: first.defaultCatalog, tokensEnabled: first.tokensEnabled, tokenUsers: first.tokenUsers, verboseAudit: first.verboseAudit },
    { label: null, dateFormat: 'locale', timeFormat: 'locale', defaultCatalog: 'workspace', tokensEnabled: true, tokenUsers: ['users'], verboseAudit: false });
  const saved = await put({ ...workspace, label: { text: '  Produção ', color: 'coral' }, dateFormat: 'DD/MM/YYYY', timeFormat: 'HH:mm' });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(saved.json().label, { text: 'Produção', color: 'coral' });
  // Old client (without options) changes the name and does not delete the rest.
  const old = await put({ ...workspace, name: 'Acervo Central' });
  assert.equal(old.statusCode, 200, old.body);
  assert.equal(old.json().dateFormat, 'DD/MM/YYYY'); assert.deepEqual(old.json().label, { text: 'Produção', color: 'coral' });
  assert.equal((await put({ ...workspace, label: { text: '   ', color: 'coral' } })).statusCode, 400);
  assert.equal((await put({ ...workspace, dateFormat: 'dd.mm.yyyy' })).statusCode, 400);
  const missing = await put({ ...workspace, defaultCatalog: 'nao_existe' });
  assert.equal(missing.statusCode, 400); assert.deepEqual(missing.json().details, [{ field: 'defaultCatalog', reason: 'invalid' }]);
  assert.equal((await w.call('POST', '/v1/catalogs', { name: 'lake' }, 'ana')).statusCode, 201);
  assert.equal((await put({ ...workspace, defaultCatalog: 'lake' })).statusCode, 200);
  assert.equal((await put({ ...workspace, tokenUsers: ['grupo-que-nao-existe'] })).statusCode, 400);
  // Those who are not administrators do not read or record, and the refusal is recorded.
  assert.equal((await w.call('GET', '/v1/workspace-settings', undefined, 'ana')).statusCode, 404);
  assert.equal((await w.call('PUT', '/v1/workspace-settings', { ...workspace, verboseAudit: true }, 'ana', { 'if-match': '"1"' })).statusCode, 404);
  assert.ok((await audits('fundacao.workspace-settings.write')).includes('denied'));
  // Each member reads the label, formats, standard catalog and theme of dashboards (#421; no chosen theme, null) in the session.
  const session = await w.call('GET', '/v1/session', undefined, 'ana');
  assert.equal(session.statusCode, 200, session.body);
  assert.equal(session.json().workspaceName, 'Acervo');
  assert.deepEqual(session.json().workspaceDefaults, { label: { text: 'Produção', color: 'coral' }, dateFormat: 'DD/MM/YYYY', timeFormat: 'HH:mm', defaultCatalog: 'lake', dashboardTheme: null, plotlyToolbar: true, ideasPortal: true, helpCenter: true });
});

test('Permanently purge workspace storage: only the administrator; permanently erases the trash of all people, with ledger and audit', async () => {
  const one = await w.notebook('Para apagar 1'), two = await w.notebook('Para apagar 2');
  for (const item of [one, two]) assert.equal((await w.call('POST', `/v1/assets/${item.ref.id}/trash`)).statusCode, 200);
  assert.equal((await w.call('POST', '/v1/workspace-settings/purge', { target: 'workspace_storage' }, 'ana')).statusCode, 404);
  assert.deepEqual(await audits('fundacao.workspace-settings.purge'), ['denied']);
  assert.equal((await w.call('POST', '/v1/workspace-settings/purge', { target: 'everything' }, 'admin')).statusCode, 400);
  const done = await w.call('POST', '/v1/workspace-settings/purge', { target: 'workspace_storage' }, 'admin');
  assert.equal(done.statusCode, 200, done.body); assert.deepEqual(done.json(), { target: 'workspace_storage', purged: 2 });
  const ledger = await w.db.admin.query('SELECT reason FROM fundacao.deletion_ledger WHERE tenant_id=$1 AND resource_id=ANY($2)', [A, [one.ref.id, two.ref.id]]);
  assert.deepEqual(ledger.rows.map(r => r.reason), ['administrative', 'administrative']);
  assert.deepEqual((await w.call('GET', '/v1/trash')).json().items, []);
  assert.equal((await w.call('POST', `/v1/trash/${one.ref.id}/restore`)).statusCode, 404);
  assert.deepEqual(await audits('fundacao.workspace-settings.purge'), ['denied', 'allowed']);
  // Repeating finds nothing else.
  assert.deepEqual((await w.call('POST', '/v1/workspace-settings/purge', { target: 'workspace_storage' }, 'admin')).json(), { target: 'workspace_storage', purged: 0 });
});

test('Personal Access Tokens: Off neither create nor authentic; Permission Settings limits who uses; administrator sees and revokes everyone\'s tokens', async () => {
  const scopes = [{ family: 'fundacao', access: 'read' }];
  const create = (who: string) => w.call('POST', '/v1/access-tokens', { name: `Token de ${who}`, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), scopes }, who);
  const created = await create('ana'); assert.equal(created.statusCode, 201, created.body);
  const pat = created.json().secret as string, tokenId = created.json().token.id as string;
  const withPat = () => w.api.inject({ method: 'GET', url: '/v1/session', headers: { authorization: `Bearer ${pat}` } });
  assert.equal((await withPat()).statusCode, 200);
  assert.equal((await put({ ...workspace, tokensEnabled: false })).statusCode, 200);
  assert.equal((await withPat()).statusCode, 401);
  const off = await create('ana'); assert.equal(off.statusCode, 403); assert.match(off.json().message, /turned off/);
  // Only administrators can use tokens.
  assert.equal((await put({ ...workspace, tokensEnabled: true, tokenUsers: ['admin'] })).statusCode, 200);
  assert.equal((await withPat()).statusCode, 401);
  assert.equal((await create('ana')).statusCode, 403);
  const own = await create('admin'); assert.equal(own.statusCode, 201, own.body);
  assert.equal((await put({ ...workspace, tokenUsers: ['users'] })).statusCode, 200);
  assert.equal((await withPat()).statusCode, 200);
  // Settings › Identity and access › Personal access tokens › Manage.
  assert.equal((await w.call('GET', '/v1/workspace-tokens', undefined, 'ana')).statusCode, 404);
  const all = await w.call('GET', '/v1/workspace-tokens', undefined, 'admin');
  assert.equal(all.statusCode, 200, all.body);
  const listed = all.json().items.find((item: any) => item.id === tokenId);
  assert.equal(listed.subjectId, 'ana'); assert.ok(all.json().items.some((item: any) => item.id === own.json().token.id));
  assert.ok(!all.body.includes(pat));
  assert.equal((await w.call('DELETE', `/v1/workspace-tokens/${tokenId}`, undefined, 'ana', { 'if-match': listed.etag })).statusCode, 404);
  assert.equal((await w.call('DELETE', `/v1/workspace-tokens/${tokenId}`, undefined, 'admin', { 'if-match': '"' + '0'.repeat(64) + '"' })).statusCode, 409);
  const revoked = await w.call('DELETE', `/v1/workspace-tokens/${tokenId}`, undefined, 'admin', { 'if-match': listed.etag });
  assert.equal(revoked.statusCode, 200, revoked.body); assert.equal(revoked.json().revoked, true);
  assert.equal((await withPat()).statusCode, 401);
  assert.ok(!(await w.call('GET', '/v1/workspace-tokens', undefined, 'admin')).json().items.some((item: any) => item.id === tokenId));
  assert.deepEqual(await audits('developer.credential.admin-revoke'), ['allowed']);
});

test('Verbose Audit Logs: the executed command only enters the audit with the option on, and only with the digest', async () => {
  const principal = { tenantId: A, workspaceId: WS, subjectId: 'ana', subjectKind: 'human' as const, groups: [], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 60_000).toISOString() };
  const event = { principal, operation: 'queries.command.run', resource: { kind: 'query', id: 'q-verbose' }, decision: 'allowed' as const, policyVersion: 'none', requestId: 'verbose', payload: { commandDigest: 'sha256:' + 'a'.repeat(64) } };
  await w.app.withTenant(A, s => recordVerbose(s, event));
  assert.deepEqual(await audits('queries.command.run'), []);
  assert.equal((await put({ ...workspace, verboseAudit: true })).statusCode, 200);
  await w.app.withTenant(A, s => recordVerbose(s, event));
  assert.deepEqual(await audits('queries.command.run'), ['allowed']);
  assert.equal((await put({ ...workspace, verboseAudit: false })).statusCode, 200);
});
