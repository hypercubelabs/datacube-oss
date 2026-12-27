// DAT-248 / ADR-28 (slice 3b): the request session saves app.workspace_id with the workspace of the resolved identity, and the database
// hides the local objects from other workspaces of the same account. Same tenant, two workspaces (ws-1 and ws-2).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createIdentityService } from '@datacube/identity';
import { dat100World, A, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w: Dat100World;
before(async () => { w = await dat100World(); });
after(async () => w?.close());

test('Workspace identity ws-2 does not read notebook, file or list of ws-1 by API', async () => {
  const nb = await w.notebook('Só do ws-1');
  const id = nb.ref.id as string;
  assert.equal((await w.call('GET', `/v1/notebooks/${id}`)).statusCode, 200);
  assert.equal((await w.call('GET', `/v1/notebooks/${id}`, undefined, 'ana', {}, A, 'ws-2')).statusCode, 404);
  const file = await w.call('POST', '/v1/files', { name: 'Notas.md', parentId: w.home, content: '# ws-1' });
  assert.equal(file.statusCode, 201, file.body);
  const fileId = file.json().ref.id as string;
  assert.equal((await w.call('GET', `/v1/files/${fileId}`, undefined, 'ana', {}, A, 'ws-2')).statusCode, 404);
  const items = (await w.call('GET', '/v1/notebooks', undefined, 'ana', {}, A, 'ws-2')).json().items as Array<{ ref: { id: string } }> | undefined;
  assert.ok(!(items ?? []).some(item => item.ref.id === id));
});

test('identity.resolve saves app.workspace_id in the transaction: only the identity workspace is visible; unsolved, the entire tenant', async () => {
  const identity = createIdentityService({ config: w.idp.config() });
  const token = await w.idp.token({ sub: 'ana', tenant: A, workspace: 'ws-2', scope: 'datacube.read', claims: { auth_time: Math.floor(Date.now() / 1000) } });
  const verified = await identity.verify(`Bearer ${token}`);
  const sql = 'SELECT DISTINCT workspace_id FROM fundacao.assets ORDER BY 1';
  const ids = (rows: Array<{ workspace_id: string }>) => rows.map(r => r.workspace_id);
  const worker = await w.app.withTenant(A, async s => ids((await s.query<{ workspace_id: string }>(sql)).rows));
  assert.deepEqual(worker, ['ws-1', 'ws-2']);
  const request = await w.app.withTenant(A, async s => {
    const resolved = await identity.resolve(s, verified, { scope: 'read', callerKind: 'any', allowDelegation: false });
    assert.equal(resolved.principal.workspaceId, 'ws-2');
    assert.equal((await s.query<{ v: string }>("SELECT current_setting('app.workspace_id', true) AS v")).rows[0]!.v, 'ws-2');
    return ids((await s.query<{ workspace_id: string }>(sql)).rows);
  }, { subject: 'ana' });
  assert.deepEqual(request, ['ws-2']);
  // Writing to another workspace with the resolved session is rejected by database.
  await assert.rejects(w.app.withTenant(A, async s => {
    await identity.resolve(s, verified, { scope: 'read', callerKind: 'any', allowDelegation: false });
    await s.query("INSERT INTO fundacao.workspace_settings (tenant_id, workspace_id, name, default_timezone, query_limits) VALUES ($1, 'ws-9', 'x', 'UTC', '{}')", [A]);
  }, { subject: 'ana' }), /row-level security/);
  assert.equal(WS, 'ws-1');
});
