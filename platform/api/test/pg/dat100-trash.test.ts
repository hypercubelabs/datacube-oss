import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import pg from 'pg';
import { createJobScanner, createJobsScheduler } from '@datacube/jobs';
import { dat100World, A, B, WS, cells } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w: Dat100World;
before(async () => { w = await dat100World(); });
after(async () => w?.close());
test('real scheduler purges roots >30 days in each tenant/workspace; recent stays and restore purged is refused', async () => {
  const ids: string[] = [];
  for (const [tenant, workspace] of [[A, WS], [A, 'ws-2'], [B, WS]]) {
    const home = (await w.db.admin.query("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND workspace_role='home'", [tenant, workspace])).rows[0].asset_id;
    const made = await w.call('POST', '/v1/notebooks', { name: 'Lixo antigo', parentId: home, language: 'python', cells }, 'ana', {}, tenant, workspace);
    assert.equal(made.statusCode, 201, made.body); ids.push(made.json().ref.id);
    assert.equal((await w.call('POST', `/v1/assets/${made.json().ref.id}/trash`, undefined, 'ana', {}, tenant, workspace)).statusCode, 200);
  }
  const recent = await w.notebook('Lixo recente');
  assert.equal((await w.call('POST', `/v1/assets/${recent.ref.id}/trash`)).statusCode, 200);
  // Persistent fixture clock: no installation data age is changed.
  await w.db.admin.query("UPDATE fundacao.assets SET deleted_at=clock_timestamp()-interval '31 days' WHERE asset_id=ANY($1)", [ids]);
  const scanner = createJobScanner({ connectionString: w.db.systemUrl }), errors: unknown[] = [];
  assert.deepEqual(await scanner.tenants(), [A, B]);
  assert.equal(w.schedulables.filter(s => s.kind === 'workspace-trash').length, 1);
  const scheduler = createJobsScheduler({ db: w.app, scanner, schedulables: w.schedulables.filter(s => s.kind === 'workspace-trash'), intervalMs: 100, onError: e => errors.push(e) });
  try {
    scheduler.start();
    for (let count = 0; count < 40; count++) {
      if ((await w.db.admin.query('SELECT count(*)::int AS n FROM fundacao.deletion_ledger WHERE resource_id=ANY($1)', [ids])).rows[0].n === ids.length) break;
      await setTimeout(50);
    }
    const ledger = await w.db.admin.query('SELECT tenant_id,workspace_id,reason FROM fundacao.deletion_ledger WHERE resource_id=ANY($1) ORDER BY tenant_id,workspace_id', [ids]);
    assert.deepEqual(ledger.rows, [{ tenant_id: A, workspace_id: WS, reason: 'retention' }, { tenant_id: A, workspace_id: 'ws-2', reason: 'retention' }, { tenant_id: B, workspace_id: WS, reason: 'retention' }]);
    assert.deepEqual(await scanner.tenants(), []);
    const trash = await w.call('GET', '/v1/trash');
    assert.equal(trash.json().trashRetentionDays, 30); assert.deepEqual(trash.json().items.map((x: any) => x.resource.id), [recent.ref.id]);
    assert.equal((await w.call('POST', `/v1/trash/${ids[0]}/restore`)).statusCode, 404);
    assert.equal((await w.call('POST', `/v1/trash/${recent.ref.id}/restore`)).statusCode, 200);
    const audit = await w.db.admin.query("SELECT tenant_id,workspace_id,subject_id FROM fundacao.audit WHERE operation='catalog.asset.purge' AND resource_id=ANY($1) ORDER BY tenant_id,workspace_id", [ids]);
    assert.equal(audit.rows.length, 3); assert.ok(audit.rows.every(r => r.subject_id === 'svc-trash-retention'));
    assert.deepEqual(errors, []);
    const system = new pg.Client({ connectionString: w.db.systemUrl });
    try { await system.connect(); await assert.rejects(system.query('SELECT name FROM fundacao.assets'), /permission denied/); } finally { await system.end(); }
  } finally { await scheduler.close(); await scanner.close(); }
});
