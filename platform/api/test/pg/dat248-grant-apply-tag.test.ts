// DAT-248 (CAT-31): the APPLY TAG privilege, which the server guard for catalog, schema, table, volume and function, is
// granted by the same path as the grant dialogue (PUT /v1/permissions/{kind}/{id}), appears in the list and is deleted.
// (BROWSE, CREATE SCHEMA, CREATE MODEL and others) are rejected with 400: the dialog shows them disabled.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w: Dat100World;
const previous = process.env.DATACUBE_DEFAULT_WORKSPACE;
before(async () => {
  process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
  w = await dat100World();
  await w.app.withTenant(A, s => w.catalog.ensureDefaultNamespaces(s, WS, { principal: adminContext(A, WS).actor, requestId: 'dat248' }));
});
after(async () => { await w?.close(); if (previous === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = previous; });

type Grant = { principal: { kind: string; id: string }; level: string | null };
// Who manages: the object owner person; the function is created by the administration.
const owner = (kind: string) => kind === 'function' ? 'admin' : 'ana';
const grants = async (kind: string, id: string) => {
  const read = await w.call('GET', `/v1/permissions/${kind}/${id}`, undefined, owner(kind));
  assert.equal(read.statusCode, 200, read.body);
  return { etag: String(read.headers.etag), grants: read.json().grants as Grant[] };
};
const put = async (kind: string, id: string, level: string | null, policyId?: string) => {
  const { etag } = await grants(kind, id);
  return w.call('PUT', `/v1/permissions/${kind}/${id}`, { changes: [{ principal: { kind: 'human', id: 'bob' }, level, ...(policyId ? { policyId } : {}) }] }, owner(kind), { 'if-match': etag });
};

test('APPLY TAG: granted, listed and revoked by catalogue, schema, table, volume and function; unsaved ones are refused', async () => {
  assert.equal((await w.call('POST', '/v1/catalogs', { name: 'dat248g' })).statusCode, 201);
  assert.equal((await w.call('POST', '/v1/catalogs/dat248g/schemas', { name: 's' })).statusCode, 201);
  const fn = await w.call('PUT', '/v1/functions/dat248g/s/soma', { parameters: [{ name: 'v', type: 'string' }], returnType: 'string', language: 'sql', body: "concat('x',v)", comment: 'soma' }, 'admin');
  assert.equal(fn.statusCode, 201, fn.body);
  const connector = await w.call('POST', '/v1/connectors', { name: 'Tabela de tags', adapter: 'file', classification: 'internal', dedupeKeys: ['id'], schemaDrift: 'reject', file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }] }, destination: { catalog: 'dat248g', schema: 's', table: 'entrada' } });
  assert.equal(connector.statusCode, 201, connector.body);
  await w.db.admin.query(`INSERT INTO dados.volumes(tenant_id,workspace_id,volume_id,catalog_name,schema_name,name,owner_subject_id,owner_kind) VALUES($1,$2,'v-dat248g','dat248g','s','vol','ana','human')`, [A, WS]);
  const targets: Array<[string, string]> = [['catalog', 'dat248g'], ['schema', 'dat248g.s'], ['dataset', connector.json().dataset.id], ['volume', 'v-dat248g'], ['function', 'dat248g.s.soma']];
  for (const [kind, id] of targets) {
    const granted = await put(kind, id, 'APPLY TAG');
    assert.equal(granted.statusCode, 200, `${kind}: ${granted.body}`);
    const row = (await grants(kind, id)).grants.find(g => g.principal.id === 'bob' && g.level === 'APPLY TAG');
    assert.ok(row, `${kind}: APPLY TAG is listed`);
    const policyId = (row as unknown as { policyId: string }).policyId;
    assert.equal((await put(kind, id, null, policyId)).statusCode, 200, `${kind}: revogado`);
    assert.ok(!(await grants(kind, id)).grants.some(g => g.principal.id === 'bob' && g.level === 'APPLY TAG'), `${kind}: list name`);
  }
  for (const level of ['BROWSE', 'CREATE SCHEMA', 'CREATE MODEL', 'READ METADATA']) assert.equal((await put('schema', 'dat248g.s', level)).statusCode, 400, `${level} is not saved`);
  // In table, volume and function APPLY TAG does not turn another privilege by mistake: no reading together.
  assert.equal((await put('dataset', connector.json().dataset.id, 'APPLY TAG')).statusCode, 200);
  assert.ok(!(await grants('dataset', connector.json().dataset.id)).grants.some(g => g.principal.id === 'bob' && g.level === 'SELECT'));
});
