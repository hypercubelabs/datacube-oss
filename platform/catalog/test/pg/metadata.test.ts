// Public procurement and metadata isolation: only disposable PostgreSQL, no product installation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { unwrap } from '../../src/index.ts';
import { A, B, WS, buildWorld, ctx, human, refusalOf } from './world.ts';

test('metadata: table, column, competing CAS, restricted replay and FORCE RLS', async () => {
  const w = await buildWorld();
  const admin = human('admin', A, ['admins']);
  const name = { catalog: 'workspace', schema: 'default', table: 'orders' };
  try {
    const asset = await w.asset(A, 'dataset', 'Metadados');
    await w.commit(A, asset.ref.id, { expected: null, next: 'metadata-snapshot' });
    await w.run(A, async s => {
      await w.catalog.ensureDefaultNamespaces(s, WS, { principal: admin.principal, requestId: ctx.requestId });
      await w.catalog.registerTable(s, WS, { ...name, datasetId: asset.ref.id, createdBy: 'admin', now: w.clock.current });
    });
    const editTable = (body: unknown, revision: number, key: string) => w.run(A, async s => unwrap(await w.catalog.updateTableMetadata(s, admin, name, body, revision, key, ctx)));
    const editColumn = (column: string, body: unknown, revision: number, key: string) => w.run(A, async s => unwrap(await w.catalog.updateColumnMetadata(s, admin, name, column, body, revision, key, ctx)));
    await editColumn('secret', { comment: 'Comentário restrito', tags: ['restrito'] }, 1, 'secret-comment');
    const body = { description: 'Pedidos publicados', tags: ['financeiro'] };
    const changed = await editTable(body, 1, 'table-edit');
    assert.equal(changed.description, body.description);
    assert.deepEqual(changed.tags, body.tags);
    assert.equal(changed.metadataRevision, 2);
    assert.equal(changed.columnMetadata?.find(c => c.name === 'secret')?.comment, 'Comentário restrito');
    assert.deepEqual(await editTable(body, 1, 'table-edit'), changed);
    assert.equal((await refusalOf(editTable(body, 1, 'stale-table'))).status, 409);
    for (const tags of [Array.from({ length: 51 }, (_, n) => `tag-${n}`), ['x'.repeat(257)]]) {
      assert.equal((await refusalOf(editTable({ description: null, tags }, 2, 'bad-tags'))).status, 400);
    }
    const races = await Promise.allSettled([
      editColumn('id', { comment: 'Primeira', tags: ['chave'] }, 1, 'race-a'),
      editColumn('id', { comment: 'Segunda', tags: ['identificador'] }, 1, 'race-b'),
    ]);
    assert.equal(races.filter(r => r.status === 'fulfilled').length, 1);
    const rejected = races.find(r => r.status === 'rejected');
    assert.ok(rejected?.status === 'rejected' && rejected.reason instanceof Refusal);
    assert.equal(rejected.reason.status, 409);
    const detail = unwrap(await w.run(A, s => w.catalog.getTable(s, admin, name, ctx)));
    assert.equal(detail.columnMetadata?.find(c => c.name === 'id')?.revision, 2);
    await w.rule(A, { policyId: 'admins-dataset', subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write', 'delete'], allowedColumns: ['id', 'region', 'amount'] });
    const restrictedReplay = await editTable(body, 1, 'table-edit');
    assert.equal(restrictedReplay.columns.some(c => c.name === 'secret'), false);
    assert.equal(restrictedReplay.columnMetadata?.some(c => c.name === 'secret'), false);
    assert.equal((await refusalOf(w.run(A, s => w.catalog.updateTableMetadata(s, human('stranger'), name, body, 2, 'denied', ctx)))).status, 404);
    const otherTenant = await w.run(B, s => s.query('SELECT * FROM dados.table_column_metadata'));
    assert.equal(otherTenant.rows.length, 0);
    const otherWorkspace = await w.run(A, s => w.catalog.getTable(s, { ...admin, principal: { ...admin.principal, workspaceId: 'other-ws' } }, name, ctx));
    assert.equal((await refusalOf(Promise.resolve(otherWorkspace))).status, 404);
    const protection = (await w.testDb.admin.query("SELECT c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner) AS owner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='dados' AND c.relname='table_column_metadata'")).rows[0];
    assert.deepEqual(protection, { relrowsecurity: true, relforcerowsecurity: true, owner: 'dados_owner' });
  } finally { await w.close(); }
});
