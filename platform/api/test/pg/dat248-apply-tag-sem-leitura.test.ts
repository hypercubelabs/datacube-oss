// DAT-248 (CAT-31): As in the reference, APPLY TAG plus USE CATALOG and USE SCHEMA are enough to tag a table; read the data is not
// required. Without USE, the tag is refused (404 as an object that is not seen). And APPLY TAG does not give reading: the table reads is still refused.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dat100World, A, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w: Dat100World;
before(async () => { w = await dat100World(); });
after(async () => w?.close());

const grant = async (kind: string, id: string, level: string) => {
  const read = await w.call('GET', `/v1/permissions/${kind}/${id}`, undefined, 'ana');
  assert.equal(read.statusCode, 200, read.body);
  const done = await w.call('PUT', `/v1/permissions/${kind}/${id}`, { changes: [{ principal: { kind: 'human', id: 'bob' }, level }] }, 'ana', { 'if-match': String(read.headers.etag) });
  assert.equal(done.statusCode, 200, `${kind} ${level}: ${done.body}`);
};

test('APPLY TAG only tags with USE on parents without giving data reading', async () => {
  assert.equal((await w.call('POST', '/v1/catalogs', { name: 'dat248t' })).statusCode, 201);
  assert.equal((await w.call('POST', '/v1/catalogs/dat248t/schemas', { name: 's' })).statusCode, 201);
  const connector = await w.call('POST', '/v1/connectors', { name: 'Tabela marcada', adapter: 'file', classification: 'internal', dedupeKeys: ['id'], schemaDrift: 'reject', file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }] }, destination: { catalog: 'dat248t', schema: 's', table: 'entrada' } });
  assert.equal(connector.statusCode, 201, connector.body);
  const id = connector.json().dataset.id as string, url = `/v1/tags/dataset/${id}`;
  const tag = (key: string) => w.call('PUT', url, { tags: [{ key, value: 'v' }] }, 'bob', { 'if-match': '"1"' });
  await grant('dataset', id, 'APPLY TAG');
  // No USE CATALOG and USE SCHEMA: refused.
  assert.equal((await tag('sem_use')).statusCode, 404);
  await grant('catalog', 'dat248t', 'USE CATALOG');
  assert.equal((await tag('so_catalogo')).statusCode, 404, 'USE SCHEMA missing');
  await grant('schema', 'dat248t.s', 'USE SCHEMA');
  const applied = await tag('com_use');
  assert.equal(applied.statusCode, 200, applied.body);
  assert.ok(applied.json().tags.some((t: { key: string }) => t.key === 'com_use'));
  // APPLY TAG does not give reading: neither the table metadata (which ask for reading) nor the record in recent open for bob.
  assert.equal((await w.call('GET', url, undefined, 'bob')).statusCode, 404);
  assert.equal((await w.call('POST', '/v1/recents', { resource: { tenantId: A, workspaceId: WS, kind: 'dataset', id, version: 'current' } }, 'bob')).statusCode, 404);
});
