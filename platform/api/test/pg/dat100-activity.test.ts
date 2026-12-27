import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { adminContext, seedDuckdbEngine, seedPythonEngine, testBudget } from '@datacube/runs/testing';
import { identityOf } from '@datacube/runs/pg-world';
import { unwrap } from '@datacube/catalog';
import { dat100World, A, B, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w: Dat100World;
before(async () => { w = await dat100World(); });
after(async () => w?.close());
const ref = (kind: string, id: string) => ({ tenantId: A, workspaceId: WS, kind, id, version: 'current' });

test('S10 pipeline in bookmarks and Recents: description by the owner, isolated subject and untitled revocation',async()=>{
 const runtime=await w.app.withTenant(A,async s=>{
  const a=adminContext(A,WS),engine=await seedPythonEngine(s,a,WS);
  for(const kind of ['pipeline','runtime'])await publishPolicy(s,a,{policyId:'activity-'+kind,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind},operations:['create','read','write','execute']});
  return engine.runtime;
 });
 assert.equal((await w.call('POST','/v1/catalogs',{name:'activity_pipeline'})).statusCode,201);
 assert.equal((await w.call('POST','/v1/catalogs/activity_pipeline/schemas',{name:'public'})).statusCode,201);
 const created=await w.call('POST','/v1/declarative-pipelines',{name:'Pipeline privado S10',catalog:'activity_pipeline',schema:'public',mode:'triggered',dialect:'sqlite',runtime,budget:testBudget,sources:[{name:'source',sql:'SELECT 1 AS id',dependsOn:[],inputs:[],outputSchema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false}]}}]});
 assert.equal(created.statusCode,201,created.body);const id=created.json().id,resource=ref('pipeline',id),url='/v1/favorites/pipeline/'+id;
 assert.equal((await w.call('PUT',url,undefined,'bob')).statusCode,404);
 const before=await w.call('GET','/v1/permissions/pipeline/'+id);
 const grant=await w.call('PUT','/v1/permissions/pipeline/'+id,{changes:[{principal:{kind:'human',id:'bob'},level:'view'}]},'ana',{'if-match':String(before.headers.etag)});assert.equal(grant.statusCode,200,grant.body);
 const favorite=await w.call('PUT',url,undefined,'bob');assert.equal(favorite.statusCode,200,favorite.body);assert.equal(favorite.json().kind,'pipeline');assert.equal(favorite.json().name,'Pipeline privado S10');
 const opened=await w.call('POST','/v1/recents',{resource},'bob');assert.equal(opened.statusCode,201,opened.body);assert.equal(opened.json().favorite,true);
 for(const endpoint of ['favorites','recents']){
  assert.equal((await w.call('GET',`/v1/${endpoint}?kind=pipeline`,undefined,'bob')).json().items[0].resource.id,id);
  assert.deepEqual((await w.call('GET',`/v1/${endpoint}?kind=pipeline`)).json().items,[],'activity belongs to the subject who registered it');
 }
 assert.equal((await w.call('POST','/v1/recents',{resource:{...resource,tenantId:B}},'bob')).statusCode,404);
 const current=await w.call('GET','/v1/permissions/pipeline/'+id);
 assert.equal((await w.call('PUT','/v1/permissions/pipeline/'+id,{changes:[{principal:{kind:'human',id:'bob'},level:null}]},'ana',{'if-match':String(current.headers.etag)})).statusCode,200);
 for(const endpoint of ['favorites','recents']){const hidden=await w.call('GET',`/v1/${endpoint}?kind=pipeline`,undefined,'bob');assert.deepEqual(hidden.json().items,[]);assert.ok(!hidden.body.includes('Pipeline privado S10'));}
 assert.equal((await w.call('POST','/v1/recents',{resource},'bob')).statusCode,404);
});
test('notebook in Recents and bookmarks with nome/caminho; no reading missing, no revealing title', async () => {
  const doc = await w.notebook('Notebook privado'), resource = ref('notebook', doc.ref.id);
  const opened = await w.call('POST', '/v1/recents', { resource });
  assert.equal(opened.statusCode, 201, opened.body);
  assert.equal(opened.json().name, 'Notebook privado');
  assert.equal(opened.json().path, '/Users/ana@example.invalid');
  assert.equal(opened.json().kind, 'notebook');
  assert.equal((await w.call('PUT', `/v1/favorites/notebook/${doc.ref.id}`)).statusCode, 200);
  assert.equal((await w.call('GET', '/v1/recents?kind=notebook')).json().items[0].favorite, true);
  assert.equal((await w.call('GET', '/v1/favorites?kind=notebook')).json().items[0].resource.id, doc.ref.id);
  assert.equal((await w.call('POST', '/v1/recents', { resource: { ...resource, workspaceId: 'ws-2' } })).statusCode, 404);
  assert.equal((await w.call('POST', '/v1/recents', { resource: { ...resource, tenantId: B } })).statusCode, 404);
  assert.equal((await w.call('POST', '/v1/recents', { resource }, 'bob')).statusCode, 404);
  const grant = (expiresAt?: string) => w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), {
    policyId: 'bob-notebook', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'notebook', id: doc.ref.id }, operations: ['read'], ...(expiresAt ? { expiresAt: new Date(expiresAt) } : {}),
  }));
  await grant();
  assert.equal((await w.call('POST', '/v1/recents', { resource }, 'bob')).statusCode, 201);
  assert.equal((await w.call('PUT', `/v1/favorites/notebook/${doc.ref.id}`, undefined, 'bob')).statusCode, 200);
  await grant(new Date(Date.now() - 1000).toISOString());
  for (const endpoint of ['recents', 'favorites']) {
    const hidden = await w.call('GET', `/v1/${endpoint}?kind=notebook`, undefined, 'bob');
    assert.deepEqual(hidden.json().items, []); assert.ok(!hidden.body.includes('Notebook privado'));
  }
  assert.equal((await w.call('DELETE', `/v1/favorites/notebook/${doc.ref.id}`)).statusCode, 204);
});
test('dashboard, alert, job and Tess agent: types, filters, favorites and downers refusals', async () => {
  const checked = async (url: string, body: unknown) => {
    const r = await w.call('POST', url, body); assert.equal(r.statusCode, 201, r.body); return r.json();
  };
  const dashboard = await checked('/v1/dashboards', { title: 'Dashboard DAT-100', pages: [{ id: 'overview', title: 'Visão geral', widgets: [{ id: 'total', title: 'Total', kind: 'counter', query: { ...ref('query', 'dat100-query'), version: '1' }, mapping: { value: 'id' } }] }] });
  const agent = await checked('/v1/tess-agents', { name: 'Tess DAT-100', description: 'Agente de teste DAT-100', datasets: [], instructions: 'Responda com SQL seguro.', sqlExamples: [], modelPolicy: 'default' });
  await checked('/v1/catalogs', { name: 'dat100' });
  await checked('/v1/catalogs/dat100/schemas', { name: 'public' });
  const connector = await checked('/v1/connectors', { name: 'Entrada', adapter: 'file', classification: 'internal', dedupeKeys: ['id'], schemaDrift: 'reject', file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }] }, destination: { catalog: 'dat100', schema: 'public', table: 'input' } });
  // Snapshot Fixture of the physical catalog; authorization, API and persistence pass through the real services and FORCE RLS.
  await w.app.withTenant(A, async s => unwrap(await w.catalog.commitSnapshot(s, identityOf(A, 'ana'), {
    commit: { dataset: ref('dataset', connector.dataset.id), expectedSnapshotId: null, newSnapshotId: 'snapshot-dat100', metadataDigest: `sha256:${'1'.repeat(64)}`, runId: 'fixture', attemptId: 'attempt', fencingToken: 1, idempotencyKey: 'snapshot-dat100', validatedOutputDigest: `sha256:${'2'.repeat(64)}` },
    schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }] }, format: 'iceberg', physicalBinding: ref('iceberg-binding', 'dat100'),
  }, { requestId: 'dat100-fixture' })));
  const query = await checked('/v1/queries:save', { queryId: 'dat100-query', sql: `SELECT id FROM "${connector.dataset.id}"`, dialect: 'duckdb', parameters: null, datasets: [ref('dataset', connector.dataset.id)] });
  const budget = { cpuMillis: 1000, memoryBytes: 268435456, timeoutSeconds: 30, inputBytes: 1024, outputBytes: 1024, egressHosts: [], maxCalls: 0 };
  const alert = await checked('/v1/alerts', { name: 'Alerta DAT-100', parentId: w.home, sql: 'SELECT 3 AS id', parameters: {}, budget, condition: { column: 'id', operator: '>', value: { type: 'integer', value: '2' } }, schedule: { startAt: new Date().toISOString(), intervalSeconds: 60 } });
  assert.ok((await w.call('GET', `/v1/folders/${w.home}/items`)).json().items.some((x:any)=>x.kind==='alert' && x.ref.id===alert.ref.id));
  // The job fixes the query runtime (duckdb@1) when created: runtime needs to be installed, as in the actual installation.
  await w.app.withTenant(A, s => seedDuckdbEngine(s, adminContext(A, WS), WS));
  const job = await checked('/v1/jobs', { name: 'Job DAT-100', description: 'Job de teste DAT-100', tags: [], schedule: null, tasks: [{ id: 'query', kind: 'query', query: query.ref, parameters: {}, budget }] });
  for (const [kind, id, itemKind, name] of [
    ['app', dashboard.application.ref.id, 'dashboard', 'Dashboard DAT-100'], ['genie_agent', agent.ref.id, 'genie_agent', 'Tess DAT-100'], ['alert', alert.ref.id, 'alert', 'Alerta DAT-100'], ['job', job.ref.id, 'job', 'Job DAT-100'],
  ]) {
    const opened = await w.call('POST', '/v1/recents', { resource: ref(kind!, id!) });
    assert.equal(opened.statusCode, 201, opened.body); assert.equal(opened.json().kind, itemKind); assert.equal(opened.json().name, name);
    assert.equal((await w.call('PUT', `/v1/favorites/${kind}/${id}`)).statusCode, 200);
    assert.equal((await w.call('GET', `/v1/recents?kind=${itemKind}`)).json().items[0].resource.id, id);
    assert.equal((await w.call('GET', `/v1/favorites?kind=${itemKind}`)).json().items[0].name, name);
    assert.equal((await w.call('POST', '/v1/recents', { resource: ref(kind!, id!) }, 'bob')).statusCode, 404);
    assert.equal((await w.call('PUT', `/v1/favorites/${kind}/${id}`, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('DELETE', `/v1/favorites/${kind}/${id}`)).statusCode, 204);
  }
});
