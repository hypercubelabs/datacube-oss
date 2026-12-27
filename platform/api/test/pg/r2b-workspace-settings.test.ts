// DAT-248 round 2 (R2B) of Settings › Workspace admin › Advanced, on the server: Disposable PostgreSQL and IdP of test.
// SET-16 "Permanently purge all revision history" (Timeframe + Purge), SET-14 "Restrict sharing" (rule applied in PUT /v1/permissions) and SET-09 "Workspace theme".
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { grantMembership } from '@datacube/identity';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, WS, cells } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';

let w: Dat100World;
const workspace = { name: 'Acervo', defaultTimezone: 'UTC', queryLimits: { timeoutSeconds: 300, maxRows: 10000 }, trashRetentionDays: 30, creationPermissions: {} };
before(async () => {
  w = await dat100World();
  await w.app.withTenant(A, async s => {
    const ctx = adminContext(A, WS);
    await publishPolicy(s, ctx, { policyId: 'admin-project', workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind: 'project', id: WS }, operations: ['read', 'write'] });
    await grantMembership(s, ctx, { workspaceId: WS, subjectId: 'bob', subjectKind: 'human', groups: ['analistas'] });
    await grantMembership(s, ctx, { workspaceId: WS, subjectId: 'carla', subjectKind: 'human', groups: [] });
  });
  await w.db.admin.query("INSERT INTO fundacao.workspace_groups(tenant_id,workspace_id,group_id,name,created_by) VALUES ($1,$2,'analistas','Analistas','admin') ON CONFLICT DO NOTHING", [A, WS]);
});
after(async () => w?.close());

const audits = async (operation: string) => (await w.db.admin.query('SELECT decision FROM fundacao.audit WHERE tenant_id=$1 AND operation=$2 ORDER BY occurred_at', [A, operation])).rows.map(r => r.decision);
async function putSettings(body: Record<string, unknown>) {
  const current = await w.call('GET', '/v1/workspace-settings', undefined, 'admin'); assert.equal(current.statusCode, 200, current.body);
  return w.call('PUT', '/v1/workspace-settings', { ...workspace, ...body }, 'admin', { 'if-match': current.headers.etag as string });
}

test('SET-16: purge of notebook version history by timeframe; the current version stays; only administrator; refusals and audit', async () => {
  const nb = await w.notebook('Histórico');
  let revision = nb.revision as number;
  for (const text of ['v2', 'v3']) {
    const saved = await w.call('PUT', `/v1/notebooks/${nb.ref.id}`, { cells: [...cells, { id: 'extra', kind: 'markdown', source: text }] }, 'ana', { 'if-match': `"${revision}"` });
    assert.equal(saved.statusCode, 200, saved.body); revision = saved.json().revision;
  }
  const versions = async () => (await w.call('GET', `/v1/notebooks/${nb.ref.id}/versions`)).json().items.map((v: { version: { ref: { version: string } } }) => v.version.ref.version);
  assert.deepEqual(await versions(), ['v1', 'v2', 'v3']);
  // v1 and v2 get 10 days; v3 (the current one) also ages: the current one never leaves.
  await w.db.admin.query("UPDATE fundacao.versions SET created_at=clock_timestamp()-interval '10 days' WHERE tenant_id=$1 AND asset_id=$2", [A, nb.ref.id]);
  const anaPurge = await w.call('POST', '/v1/workspace-settings/purge', { target: 'revision_history', timeframe: '7d' }, 'ana');
  assert.equal(anaPurge.statusCode, 404, anaPurge.body);
  assert.equal((await w.call('POST', '/v1/workspace-settings/purge', { target: 'revision_history' }, 'admin')).statusCode, 400);
  assert.equal((await w.call('POST', '/v1/workspace-settings/purge', { target: 'revision_history', timeframe: '1y' }, 'admin')).statusCode, 400);
  assert.equal((await w.call('POST', '/v1/workspace-settings/purge', { target: 'workspace_storage', timeframe: '7d' }, 'admin')).statusCode, 400);
  // 14 days and older: nothing (the versions have 10 days).
  assert.deepEqual((await w.call('POST', '/v1/workspace-settings/purge', { target: 'revision_history', timeframe: '14d' }, 'admin')).json(), { target: 'revision_history', purged: 0 });
  const done = await w.call('POST', '/v1/workspace-settings/purge', { target: 'revision_history', timeframe: '7d' }, 'admin');
  assert.equal(done.statusCode, 200, done.body); assert.deepEqual(done.json(), { target: 'revision_history', purged: 2 });
  assert.deepEqual(await versions(), ['v3']);
  assert.equal((await w.call('GET', `/v1/notebooks/${nb.ref.id}/versions/v1`)).statusCode, 404);
  const current = await w.call('GET', `/v1/notebooks/${nb.ref.id}`); assert.equal(current.statusCode, 200); assert.equal(current.json().version.ref.version, 'v3');
  assert.deepEqual((await w.call('POST', '/v1/workspace-settings/purge', { target: 'revision_history', timeframe: '24h' }, 'admin')).json(), { target: 'revision_history', purged: 0 });
  assert.deepEqual(await audits('fundacao.workspace-settings.purge'), ['denied', 'allowed', 'allowed', 'allowed']);
  // The application continues without direct DELETE in history; the function only deletes what is not the current version.
  await assert.rejects(w.app.withTenant(A, s => s.query('DELETE FROM transformacao.notebook_versions')), /permission denied/);
  assert.equal((await w.app.withTenant(A, s => s.query('SELECT transformacao.purge_notebook_revisions($1,$2::text[],$3::int[]) AS n', [WS, [nb.ref.id], [3]]))).rows[0]?.n, 0);
  // Another tenant doesn't reach the versions of this.
  assert.equal((await w.app.withTenant('dat100-b', s => s.query('SELECT transformacao.purge_notebook_revisions($1,$2::text[],$3::int[]) AS n', [WS, [nb.ref.id], [3]]))).rows[0]?.n, 0);
});

test('SET-14: Restrict sharing refuses those acting by the restricted group; own owner and concession continue; system groups and nonexistent refused', async () => {
  const nb = await w.notebook('Compartilhado');
  const perms = async (who: string) => { const r = await w.call('GET', `/v1/permissions/notebook/${nb.ref.id}`, undefined, who); assert.equal(r.statusCode, 200, r.body); return r; };
  const share = async (who: string, principal: { kind: string; id: string }, level: string | null) => { const current = await perms(who); return w.call('PUT', `/v1/permissions/notebook/${nb.ref.id}`, { changes: [{ principal, level }] }, who, { 'if-match': current.headers.etag as string }); };
  // Owner gives Can Manage to the analysts group; Bob (of the group) shares with Carla before the restriction.
  assert.equal((await share('ana', { kind: 'group', id: 'analistas' }, 'manage')).statusCode, 200);
  assert.equal((await share('bob', { kind: 'human', id: 'carla' }, 'view')).statusCode, 200);
  assert.equal((await putSettings({ restrictSharingGroups: ['users'] })).statusCode, 400);
  assert.equal((await putSettings({ restrictSharingGroups: ['nao-existe'] })).statusCode, 400);
  const saved = await putSettings({ restrictSharingGroups: ['analistas'] });
  assert.equal(saved.statusCode, 200, saved.body); assert.deepEqual(saved.json().restrictSharingGroups, ['analistas']);
  // Acting by the restricted group, Bob does not share or revoke; the refusal explains and stays in audit.
  const refused = await share('bob', { kind: 'human', id: 'carla' }, 'edit');
  assert.equal(refused.statusCode, 403, refused.body); assert.match(refused.json().message, /Sharing is restricted/);
  assert.equal((await share('bob', { kind: 'human', id: 'carla' }, null)).statusCode, 403);
  assert.deepEqual(await audits('permissions.restricted_sharing'), ['denied', 'denied']);
  // Bob continues reading permissions (see is not sharing).
  await perms('bob');
  // The owner, in its own name, continues to share; with Can Manage direct, Bob also.
  assert.equal((await share('ana', { kind: 'human', id: 'bob' }, 'manage')).statusCode, 200);
  assert.equal((await share('bob', { kind: 'human', id: 'carla' }, 'edit')).statusCode, 200);
  // Without the restriction, the group is back on track; old client (without the option) does not delete the list.
  assert.deepEqual((await putSettings({ name: 'Acervo 2' })).json().restrictSharingGroups, ['analistas']);
  assert.deepEqual((await putSettings({ restrictSharingGroups: [] })).json().restrictSharingGroups, []);
  // Real group also applies in Permission Settings of Personal Access Tokens (before reading the groups it was empty and refused everyone).
  assert.deepEqual((await putSettings({ tokenUsers: ['analistas'] })).json().tokenUsers, ['analistas']);
});

test('SET-09: Workspace theme saved by the administrator, delivered to every member in the session; invalid and non-admin color refused', async () => {
  const theme = { canvasBackground: '#F5F5F5', widgetBackground: null, widgetBorder: '#DDDDDD', selection: '#2272B4', fontColor: null, titleAlignment: 'center', categoricalColors: ['#2272B4', '#E8590C'] };
  const saved = await putSettings({ dashboardTheme: theme });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(saved.json().dashboardTheme, theme);
  // Every member receives the theme for the session (his dashboards use).
  const session = await w.call('GET', '/v1/session', undefined, 'ana');
  assert.equal(session.statusCode, 200, session.body);
  assert.deepEqual(session.json().workspaceDefaults.dashboardTheme, theme);
  // A client who doesn't know the theme doesn't erase it.
  assert.equal((await putSettings({})).statusCode, 200);
  assert.deepEqual((await w.call('GET', '/v1/workspace-settings', undefined, 'admin')).json().dashboardTheme, theme);
  // Color outside #RRGGBB (including attempt to inject CSS) and palette above 20:400, nothing changes.
  for (const bad of [{ ...theme, fontColor: 'red' }, { ...theme, canvasBackground: '#fff;background:url(x)' }, { ...theme, categoricalColors: Array(21).fill('#000000') }, { ...theme, titleAlignment: 'justify' }])
    assert.equal((await putSettings({ dashboardTheme: bad })).statusCode, 400);
  // Only the workspace administrator records.
  const current = await w.call('GET', '/v1/workspace-settings', undefined, 'admin');
  const denied = await w.call('PUT', '/v1/workspace-settings', { ...workspace, dashboardTheme: null }, 'ana', { 'if-match': current.headers.etag as string });
  assert.ok([403, 404].includes(denied.statusCode), denied.body);
  assert.deepEqual((await w.call('GET', '/v1/workspace-settings', undefined, 'admin')).json().dashboardTheme, theme);
  // Remove: Returns to default.
  const removed = await putSettings({ dashboardTheme: null });
  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal((await w.call('GET', '/v1/session', undefined, 'ana')).json().workspaceDefaults.dashboardTheme, null);
});

test('SET-28: e-mails operating — admin saves (lowcase, without repeating), not admin 403/404, e-mail invalid 400, If-Match and Idempotency-Key', async () => {
  const before = await w.call('GET', '/v1/workspace-settings', undefined, 'admin');
  assert.equal(before.statusCode, 200, before.body); assert.deepEqual(before.json().operationalEmails, []);
  const etag = before.headers.etag as string;
  const body = { ...workspace, operationalEmails: ['Ops@Example.com', 'ops@example.com', 'sre@example.com'] };
  // No If-Match: 400. No Idempotency-Key: 400. Old If-Match: 409, invalid E-mail: 400. More than 20: 400.
  assert.equal((await w.call('PUT', '/v1/workspace-settings', body, 'admin')).statusCode, 400);
  assert.equal((await w.call('PUT', '/v1/workspace-settings', { ...workspace, operationalEmails: ['sem-arroba'] }, 'admin', { 'if-match': etag })).statusCode, 400);
  assert.equal((await w.call('PUT', '/v1/workspace-settings', { ...workspace, operationalEmails: Array.from({ length: 21 }, (_, i) => `u${i}@example.com`) }, 'admin', { 'if-match': etag })).statusCode, 400);
  assert.equal((await w.call('PUT', '/v1/workspace-settings', body, 'admin', { 'if-match': '"999"' })).statusCode, 409);
  // No administrator: refused (404, like the other rules of the administrator) and nothing changes.
  const denied = await w.call('PUT', '/v1/workspace-settings', body, 'ana', { 'if-match': etag });
  assert.ok([403, 404].includes(denied.statusCode), denied.body);
  const saved = await w.call('PUT', '/v1/workspace-settings', body, 'admin', { 'if-match': etag, 'idempotency-key': 'set28-save' });
  assert.equal(saved.statusCode, 200, saved.body); assert.deepEqual(saved.json().operationalEmails, ['ops@example.com', 'sre@example.com']);
  // Same key and same body: re-execution returns the same result without further revision.
  const replay = await w.call('PUT', '/v1/workspace-settings', body, 'admin', { 'if-match': etag, 'idempotency-key': 'set28-save' });
  assert.equal(replay.statusCode, 200, replay.body); assert.equal(replay.json().revision, saved.json().revision);
  // Request without field (old client) does not delete the list; remove a e-mail saves the smaller list.
  const keep = await putSettings({});
  assert.equal(keep.statusCode, 200, keep.body); assert.deepEqual(keep.json().operationalEmails, ['ops@example.com', 'sre@example.com']);
  const removed = await putSettings({ operationalEmails: ['sre@example.com'] });
  assert.deepEqual(removed.json().operationalEmails, ['sre@example.com']);
  assert.deepEqual((await w.call('GET', '/v1/workspace-settings', undefined, 'admin')).json().operationalEmails, ['sre@example.com']);
  assert.ok((await audits('fundacao.workspace-settings.write')).includes('allowed'));
});
