// DAT-248 round 5 (R5E), Settings › Workspace admin on server: Disposable PostgreSQL and IdP test.
// SET-19 Ideas Portal (send, votes, administrator's only status, turn-on and off option) and Help Center (install address in session),
// SET-07 Plotly option in workspaceDefaults and SET-17 "Permanently purge cluster logs" (workspace computing logs).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { contentDigest } from '@datacube/runs';
import { adminContext, seedDuckdbEngine } from '@datacube/runs/testing';
import { dat100World, A, B, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';

let w: Dat100World;
const workspace = { name: 'Acervo', defaultTimezone: 'UTC', queryLimits: { timeoutSeconds: 300, maxRows: 10000 }, trashRetentionDays: 30, creationPermissions: {} };
before(async () => {
  w = await dat100World();
  await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'admin-project', workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind: 'project', id: WS }, operations: ['read', 'write'] }));
});
after(async () => w?.close());

const audits = async (operation: string) => (await w.db.admin.query('SELECT decision FROM fundacao.audit WHERE tenant_id=$1 AND operation=$2 ORDER BY occurred_at', [A, operation])).rows.map(r => r.decision);
async function putSettings(body: Record<string, unknown>) {
  const current = await w.call('GET', '/v1/workspace-settings', undefined, 'admin'); assert.equal(current.statusCode, 200, current.body);
  return w.call('PUT', '/v1/workspace-settings', { ...workspace, ...body }, 'admin', { 'if-match': current.headers.etag as string });
}

test('SET-19 Ideas Portal: send, vote, filter, change the status (administrator only) and hang up by Settings', async () => {
  assert.equal((await w.call('GET', '/v1/ideas', undefined, null)).statusCode, 401);
  assert.equal((await w.call('POST', '/v1/ideas', { title: '  ' })).statusCode, 400);
  assert.equal((await w.call('POST', '/v1/ideas', { title: 'Exportar o mapa', extra: 1 })).statusCode, 400);
  const created = await w.call('POST', '/v1/ideas', { title: 'Exportar o mapa em PDF', description: 'Hoje só dá para tirar print.' }, 'ana', { 'idempotency-key': 'idea-pdf' });
  assert.equal(created.statusCode, 201, created.body);
  const pdf = created.json();
  assert.deepEqual([pdf.state, pdf.votes, pdf.voted, pdf.createdBy, pdf.revision, pdf.canChangeState], ['needs_review', 0, false, 'ana', 1, false]);
  // Same key of idempotence returns the same idea.
  assert.equal((await w.call('POST', '/v1/ideas', { title: 'Exportar o mapa em PDF', description: 'Hoje só dá para tirar print.' }, 'ana', { 'idempotency-key': 'idea-pdf' })).json().id, pdf.id);
  const tema = (await w.call('POST', '/v1/ideas', { title: 'Tema escuro no editor' }, 'bob')).json();
  const atalho = (await w.call('POST', '/v1/ideas', { title: 'Atalho para rodar a célula' }, 'bob')).json();

  // Vote: one per person; repeat does not add up; withdraw back.
  for (const who of ['bob', 'admin', 'bob']) assert.equal((await w.call('PUT', `/v1/ideas/${pdf.id}/vote`, {}, who)).statusCode, 200);
  const voted = (await w.call('GET', `/v1/ideas/${pdf.id}`, undefined, 'bob')).json();
  assert.deepEqual([voted.votes, voted.voted], [2, true]);
  assert.equal((await w.call('PUT', `/v1/ideas/${tema.id}/vote`, {}, 'ana')).json().votes, 1);
  const unvoted = await w.call('DELETE', `/v1/ideas/${tema.id}/vote`, undefined, 'ana');
  assert.deepEqual([unvoted.statusCode, unvoted.json().votes, unvoted.json().voted], [200, 0, false]);
  assert.equal((await w.call('PUT', `/v1/ideas/${pdf.id}/vote`, { up: true }, 'ana')).statusCode, 400);

  // List: Popular puts the most voted before; Mine filters, Voted, status and search; pagination by the sort cursor.
  const titles = async (query: string, who = 'ana') => { const r = await w.call('GET', `/v1/ideas${query}`, undefined, who); assert.equal(r.statusCode, 200, r.body); return r.json().items.map((i: { title: string }) => i.title); };
  assert.equal((await titles('?sort=popular'))[0], 'Exportar o mapa em PDF');
  assert.deepEqual(await titles('?sort=recent'), ['Atalho para rodar a célula', 'Tema escuro no editor', 'Exportar o mapa em PDF']);
  assert.deepEqual(await titles('?mine=ideas'), ['Exportar o mapa em PDF']);
  assert.deepEqual(await titles('?mine=votes', 'bob'), ['Exportar o mapa em PDF']);
  assert.deepEqual(await titles('?q=CÉLULA'), ['Atalho para rodar a célula']);
  assert.deepEqual(await titles('?q=print'), ['Exportar o mapa em PDF']);
  const first = (await w.call('GET', '/v1/ideas?sort=recent&limit=2')).json();
  assert.equal(first.items.length, 2);
  const second = (await w.call('GET', `/v1/ideas?sort=recent&limit=2&cursor=${first.nextCursor}`)).json();
  assert.deepEqual([second.items.map((i: { id: string }) => i.id), second.nextCursor], [[pdf.id], null]);
  assert.equal((await w.call('GET', `/v1/ideas?sort=popular&cursor=${first.nextCursor}`)).statusCode, 400);
  assert.equal((await w.call('GET', '/v1/ideas?sort=melhores')).statusCode, 400);

  // Status: Only the workspace administrator, with If-Match; who can change receives canChangeState.
  assert.equal((await w.call('PATCH', `/v1/ideas/${pdf.id}`, { state: 'planned' }, 'ana', { 'if-match': '"1"' })).statusCode, 403);
  assert.equal((await w.call('PATCH', `/v1/ideas/${pdf.id}`, { state: 'planned' }, 'admin')).statusCode, 400);
  assert.equal((await w.call('PATCH', `/v1/ideas/${pdf.id}`, { state: 'feito' }, 'admin', { 'if-match': '"1"' })).statusCode, 400);
  assert.equal((await w.call('PATCH', `/v1/ideas/${pdf.id}`, { state: 'planned' }, 'admin', { 'if-match': '"7"' })).statusCode, 409);
  const planned = await w.call('PATCH', `/v1/ideas/${pdf.id}`, { state: 'planned' }, 'admin', { 'if-match': '"1"' });
  assert.equal(planned.statusCode, 200, planned.body);
  assert.deepEqual([planned.json().state, planned.json().revision, planned.json().canChangeState, planned.headers.etag], ['planned', 2, true, '"2"']);
  assert.deepEqual(await titles('?state=planned'), ['Exportar o mapa em PDF']);
  // Final state closes the vote.
  assert.equal((await w.call('PATCH', `/v1/ideas/${atalho.id}`, { state: 'shipped' }, 'admin', { 'if-match': '"1"' })).statusCode, 200);
  assert.equal((await w.call('PUT', `/v1/ideas/${atalho.id}/vote`, {}, 'ana')).statusCode, 409);
  assert.deepEqual(await audits('ideas.state'), ['denied', 'allowed', 'allowed']);

  // Another workspace and another tenant do not reach the idea.
  assert.equal((await w.call('GET', `/v1/ideas/${pdf.id}`, undefined, 'ana', {}, A, 'ws-2')).statusCode, 404);
  assert.deepEqual((await w.call('GET', '/v1/ideas', undefined, 'ana', {}, A, 'ws-2')).json().items, []);
  assert.equal((await w.call('PUT', `/v1/ideas/${pdf.id}/vote`, {}, 'ana', {}, B, WS)).statusCode, 404);
  // The application does not delete idea or change title after sent.
  await assert.rejects(w.app.withTenant(A, s => s.query('DELETE FROM fundacao.ideas')), /permission denied/);
  await assert.rejects(w.app.withTenant(A, s => s.query("UPDATE fundacao.ideas SET title='x'")), /permission denied/);

  // Settings › Advanced › Ideas Portal off: all routes refuse with 403 (and the refusal stays in audit); reconnected, back.
  assert.equal((await putSettings({ ideasPortal: false })).statusCode, 200);
  for (const [method, url, body] of [['GET', '/v1/ideas', undefined], ['POST', '/v1/ideas', { title: 'Outra ideia' }], ['GET', `/v1/ideas/${pdf.id}`, undefined], ['PUT', `/v1/ideas/${pdf.id}/vote`, {}]] as const)
    assert.equal((await w.call(method, url, body)).statusCode, 403, `${method} ${url}`);
  assert.equal((await w.call('PATCH', `/v1/ideas/${pdf.id}`, { state: 'future_consideration' }, 'admin', { 'if-match': '"2"' })).statusCode, 403);
  assert.ok((await audits('ideas.read')).includes('denied'));
  assert.equal((await putSettings({ ideasPortal: true })).statusCode, 200);
  assert.equal((await w.call('GET', '/v1/ideas')).statusCode, 200);
});

test('SET-07 and SET-19: The session takes the options of Plotly, Ideas Portal and Help Center and the address of the documentation', async () => {
  const session = async (who = 'ana') => { const r = await w.call('GET', '/v1/session', undefined, who); assert.equal(r.statusCode, 200, r.body); return r.json(); };
  const before = await session();
  assert.equal(before.docsUrl, 'https://datacube.hypercubelabs.xyz/docs/');
  assert.deepEqual([before.workspaceDefaults.plotlyToolbar, before.workspaceDefaults.ideasPortal, before.workspaceDefaults.helpCenter], [true, true, true]);
  // Only the administrator changes; the change is valid for everyone in workspace.
  const saved = await putSettings({ plotlyToolbar: false, helpCenter: false });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual([saved.json().plotlyToolbar, saved.json().helpCenter], [false, false]);
  const after = await session('bob');
  assert.deepEqual([after.workspaceDefaults.plotlyToolbar, after.workspaceDefaults.ideasPortal, after.workspaceDefaults.helpCenter], [false, true, false]);
  // The address comes from the installation configuration (DATACUBE_PLATFORM_HELP_DOCS_URL variable) when set.
  process.env.DATACUBE_PLATFORM_HELP_DOCS_URL = 'https://docs.example.invalid/datacube/';
  try { assert.equal((await session()).docsUrl, 'https://docs.example.invalid/datacube/'); }
  finally { delete process.env.DATACUBE_PLATFORM_HELP_DOCS_URL; }
  assert.equal((await putSettings({ plotlyToolbar: true, helpCenter: true })).statusCode, 200);
});

test('SET-17: Permanently purge cluster logs deletes the profiles of completed executions and the register of the workers who left; administrator only; audit', async () => {
  for (const tenant of [A, B]) await w.app.withTenant(tenant, async s => {
    const ctx = adminContext(tenant, WS);
    await seedDuckdbEngine(s, ctx, WS, { poolId: 'pool-logs' });
  });
  for (const tenant of [A, B]) {
    const run = async (runId: string, done: boolean) => {
      await w.db.admin.query(`INSERT INTO fundacao.runs (tenant_id, workspace_id, run_id, engine_id, pool_id, subject_id, state, spec, spec_digest, request_id, trace_id, created_at, queued_at, updated_at, finished_at, receipt, attempt_count, fencing_counter)
        VALUES ($1,$2,$3,'duckdb','pool-logs','ana',$4,'{}'::jsonb,$5,'req-fixture','trace-fixture',clock_timestamp(),clock_timestamp(),clock_timestamp(),$6,$7::jsonb,1,1)`,
        [tenant, WS, runId, done ? 'succeeded' : 'running', contentDigest(runId), done ? new Date() : null, done ? '{"id":"receipt-fixture"}' : null]);
      await w.db.admin.query(`INSERT INTO fundacao.run_attempts (tenant_id,workspace_id,run_id,attempt_id,number,fencing_token,state,worker_id,claimed_by,issued_at,heartbeat_at,expires_at,deadline_at,started_at,finished_at,outcome)
        VALUES ($1,$2,$3,'attempt-1',1,1,$4,'worker-1','dispatcher',clock_timestamp(),clock_timestamp(),clock_timestamp()+interval '1 hour',clock_timestamp()+interval '1 hour',clock_timestamp(),$5,$6)`,
        [tenant, WS, runId, done ? 'succeeded' : 'running', done ? new Date() : null, done ? 'succeeded' : null]);
      await w.db.admin.query("INSERT INTO fundacao.run_profiles (tenant_id, workspace_id, run_id, attempt_id, profile) VALUES ($1,$2,$3,'attempt-1','{\"operators\":[]}'::jsonb)", [tenant, WS, runId]);
    };
    await run('run-done', true);
    await run('run-live', false);
    for (const [id, state, container] of [['proc-gone', 'removed', 'c-gone'], ['proc-ready', 'ready', 'c-ready']] as const)
      await w.db.admin.query(`INSERT INTO fundacao.compute_processes(tenant_id,workspace_id,process_id,pool_id,worker_id,generation,container_id,fingerprint,memory_bytes,state,run_id,attempt_id,created_at,heartbeat_at)
        VALUES ($1,$2,$3,'pool-logs','w','g1',$4,'fp',1024,$5,$6,$7,'2026-11-01T10:00:00Z','2026-11-01T12:00:00Z')`, [tenant, WS, id, container, state, state === 'removed' ? 'run-done' : null, state === 'removed' ? 'attempt-1' : null]);
  }
  assert.equal((await w.call('POST', '/v1/workspace-settings/purge', { target: 'cluster_logs' }, 'ana')).statusCode, 404);
  assert.equal((await w.call('POST', '/v1/workspace-settings/purge', { target: 'cluster_logs', timeframe: '7d' }, 'admin')).statusCode, 400);
  const done = await w.call('POST', '/v1/workspace-settings/purge', { target: 'cluster_logs' }, 'admin');
  assert.equal(done.statusCode, 200, done.body);
  assert.deepEqual(done.json(), { target: 'cluster_logs', purged: 2 });
  assert.deepEqual((await w.call('POST', '/v1/workspace-settings/purge', { target: 'cluster_logs' }, 'admin')).json(), { target: 'cluster_logs', purged: 0 });
  const profiles = async (tenant: string) => (await w.db.admin.query('SELECT run_id FROM fundacao.run_profiles WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY run_id', [tenant, WS])).rows.map(r => r.run_id);
  assert.deepEqual(await profiles(A), ['run-live']);
  assert.deepEqual(await profiles(B), ['run-done', 'run-live']);
  const processes = async (tenant: string) => (await w.db.admin.query("SELECT process_id, container_id, run_id, fingerprint, memory_bytes::int AS memory, to_char(heartbeat_at - created_at, 'HH24') AS hours FROM fundacao.compute_processes WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id='pool-logs' ORDER BY process_id", [tenant, WS])).rows;
  // The removed worker loses the operating log; the hours and memory stay for Account Usage. The live worker does not change.
  assert.deepEqual(await processes(A), [{ process_id: 'proc-gone', container_id: null, run_id: null, fingerprint: 'purged', memory: 1024, hours: '02' }, { process_id: 'proc-ready', container_id: 'c-ready', run_id: null, fingerprint: 'fp', memory: 1024, hours: '02' }]);
  assert.equal((await processes(B))[0]!.container_id, 'c-gone');
  assert.deepEqual(await audits('fundacao.workspace-settings.purge'), ['denied', 'allowed', 'allowed']);
  // The application continues without direct DELETE in the profiles; the function does not reach another tenant.
  await assert.rejects(w.app.withTenant(A, s => s.query('DELETE FROM fundacao.run_profiles')), /permission denied/);
  assert.deepEqual((await w.app.withTenant(B, s => s.query('SELECT profiles, processes FROM fundacao.purge_compute_logs($1)', ['ws-sem-nada']))).rows[0], { profiles: 0, processes: 0 });
});
