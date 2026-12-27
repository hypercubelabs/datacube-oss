// Saved and Versioned Query (DAT-39) with PostgreSQL: create, version with If-Match, read, idempotence, policy (create, read the declared datasets, read the query),
// executable artifact published by the Foundation's record, And POST /v1/queries turning a run of the duckdb engine.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { QueryRequest, SavedQuery, SnapshotRef } from '@datacube/contracts-ts';
import { Denied, unwrap } from '@datacube/catalog';
import { contentDigest, getArtifact } from '@datacube/runs';
import type { Outcome } from '@datacube/runs';
import { adminContext, publishFunction, testBudget } from '@datacube/runs/testing';
import { A, B, WS, buildWorld, ctx, customersSchema, identityOf, ordersSchema } from './world.ts';
import type { QueriesWorld } from './world.ts';

let w: QueriesWorld;
let orders: { id: string; snapshot: SnapshotRef };
let customers: { id: string; snapshot: SnapshotRef };
let secret: { id: string };
const MiB = 1024 ** 2;
const ana = () => identityOf(A, 'ana');
const bia = () => identityOf(A, 'bia', { groups: ['outsiders'] });
const datasetRef = (id: string, tenant = A) => ({ tenantId: tenant, workspaceId: WS, kind: 'dataset', id, version: 'current' });
const sql = 'SELECT region, count(*) AS n, sum(amount) AS total FROM "ORDERS" GROUP BY region ORDER BY region';
const body = (extra: Record<string, unknown> = {}) => ({ queryId: 'por-regiao', sql: sql.replace('ORDERS', orders.id), dialect: 'duckdb', parameters: null, datasets: [datasetRef(orders.id)], ...extra });
const save = (request: unknown, key: string, who = ana(), tenant = A) => w.app.withTenant(tenant, s => w.queries.save(s, who, request, key, ctx));
const version = (id: string, request: unknown, expected: number, key: string, who = ana()) => w.app.withTenant(A, s => w.queries.saveVersion(s, who, id, request, expected, key, ctx));
const get = (id: string, v: string | null = null, who = ana(), tenant = A) => w.app.withTenant(tenant, s => w.queries.get(s, who, id, v, ctx));
const saved = async (promise: Promise<SavedQuery | Denied>): Promise<SavedQuery> => {
  const value = unwrap(await promise);
  assert.ok(isValid('SavedQuery', value));
  return value;
};
async function refused(promise: Promise<unknown>): Promise<[number, string]> {
  try {
    const value = await promise;
    assert.ok(value instanceof Denied || (value && typeof value === 'object' && 'ok' in value && !(value as Outcome<unknown>).ok), 'I was hoping you\'d say no.');
    const refusal = value instanceof Denied ? value.refusal : (value as unknown as { refusal: Refusal }).refusal;
    return [refusal.status, refusal.code];
  } catch (error) {
    if (error instanceof Refusal) return [error.status, error.code];
    throw error;
  }
}

before(async () => {
  w = await buildWorld();
  orders = await w.dataset(A, 'Pedidos', ordersSchema);
  customers = await w.dataset(A, 'Clientes', customersSchema);
  secret = await w.dataset(A, 'Financeiro', ordersSchema);
  await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }, { id: customers.id, columns: ['id', 'region'] }]);
});
after(async () => { await w.close(); });

test('save creates published version 1 with the artifact executable by body digest', async () => {
  const created = await saved(save(body(), 'k-1'));
  assert.deepEqual([created.ref.kind, created.ref.id, created.ref.version, created.revision, created.state, created.dialect], ['query', 'por-regiao', '1', 1, 'published', 'duckdb']);
  assert.deepEqual(created.datasets.map(dataset => [dataset.kind, dataset.id, dataset.version]), [['dataset', orders.id, 'current']]);
  // No parameters: the "sem_parametros" contract (InputContract requires a column).
  assert.deepEqual(created.parameters.schema.columns.map(column => column.name), ['sem_parametros']);
  const artifact = await w.app.withTenant(A, s => getArtifact(s, WS, 'query', 'por-regiao', '1'));
  assert.ok(artifact);
  const content = JSON.parse(artifact.content!);
  assert.deepEqual(Object.keys(content), ['language', 'dialect', 'sql', 'datasets', 'datasetRefs','parameters']);
  assert.deepEqual(content.datasetRefs,created.datasets);
  assert.deepEqual([content.language, content.dialect, content.sql, content.datasets], ['sql', 'duckdb', created.sql, [orders.id]]);
  assert.equal(artifact.manifest.digest, contentDigest(artifact.content!));
  const row = (await w.app.withTenant(A, s => s.query('SELECT artifact_digest, created_by FROM transformacao.queries WHERE query_id = $1', ['por-regiao']))).rows[0]!;
  assert.deepEqual([row.artifact_digest, row.created_by], [artifact.manifest.digest, 'ana']);
  // Read returns the same.
  assert.deepEqual(await saved(get('por-regiao')), created);
  assert.deepEqual(await saved(get('por-regiao', '1')), created);
});

test('idempotence: same key and same body returns the same query; different body is 409; repeated query with another key is 409', async () => {
  const first = await saved(save(body({ queryId: 'idem' }), 'k-idem'));
  assert.deepEqual(await saved(save(body({ queryId: 'idem' }), 'k-idem')), first);
  assert.deepEqual(await refused(save(body({ queryId: 'idem', sql: 'SELECT 1 AS um' }), 'k-idem')), [409, 'idempotency_conflict']);
  assert.deepEqual(await refused(save(body({ queryId: 'idem' }), 'k-idem-2')), [409, 'revision_conflict']);
  assert.equal((await w.app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM transformacao.queries WHERE query_id = 'idem'"))).rows[0]!.n, 1);
});

test('New version: If-Match with current version, old versions become immutable and readable', async () => {
  const v1 = await saved(save(body({ queryId: 'versionada' }), 'k-v1'));
  const v2 = await saved(version('versionada', body({ queryId: 'versionada', sql: `SELECT count(*) AS n FROM "${orders.id}"` }), 1, 'k-v2'));
  assert.deepEqual([v2.ref.version, v2.revision], ['2', 2]);
  assert.deepEqual(await refused(version('versionada', body({ queryId: 'versionada' }), 1, 'k-v2b')), [409, 'revision_conflict']);
  assert.deepEqual((await saved(get('versionada'))).ref.version, '2');
  assert.deepEqual(await saved(get('versionada', '1')), v1);
  assert.deepEqual(await refused(get('versionada', '3')), [404, 'not_found']);
  assert.deepEqual(await refused(get('versionada', 'current')), [404, 'not_found']);
  // Repeating a already completed request returns the same result even with the old If-Match.
  assert.deepEqual(await saved(version('versionada', body({ queryId: 'versionada', sql: `SELECT count(*) AS n FROM "${orders.id}"` }), 1, 'k-v2')), v2);
  // The body of version 1 was not touched: two artifacts, two digests.
  const digests = (await w.app.withTenant(A, s => s.query("SELECT version_no, artifact_digest FROM transformacao.queries WHERE query_id = 'versionada' ORDER BY version_no"))).rows;
  assert.equal(digests.length, 2);
  assert.notEqual(digests[0]!.artifact_digest, digests[1]!.artifact_digest);
  // The application cannot change or delete published version.
  await assert.rejects(w.app.withTenant(A, s => s.query("UPDATE transformacao.queries SET sql_text = 'SELECT 2' WHERE query_id = 'versionada'")), /permission denied/);
  await assert.rejects(w.app.withTenant(A, s => s.query("DELETE FROM transformacao.queries WHERE query_id = 'versionada'")), /permission denied/);
  // Versify query that does not exist: 404; body id different from the path: 400.
  assert.deepEqual(await refused(version('nao-existe', body({ queryId: 'nao-existe' }), 1, 'k-ne')), [404, 'not_found']);
  assert.deepEqual(await refused(version('versionada', body({ queryId: 'outra' }), 2, 'k-id')), [400, 'invalid_schema']);
});

test('policy: creating requires rule; each declared dataset must be readable by the author (no and no = 404); reading the query requires rule', async () => {
  assert.deepEqual(await refused(save(body({ queryId: 'sem-regra' }), 'k-bia', bia())), [403, 'forbidden']);
  assert.deepEqual(await refused(save(body({ queryId: 'dataset-proibido', datasets: [datasetRef(secret.id)] }), 'k-sec')), [404, 'not_found']);
  assert.deepEqual(await refused(save(body({ queryId: 'dataset-inexistente', datasets: [datasetRef('nao-existe')] }), 'k-nx')), [404, 'not_found']);
  assert.equal((await w.app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM transformacao.queries WHERE query_id IN ('sem-regra', 'dataset-proibido', 'dataset-inexistente')"))).rows[0]!.n, 0);
  assert.equal((await w.app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM fundacao.artifacts WHERE artifact_id IN ('sem-regra', 'dataset-proibido', 'dataset-inexistente')"))).rows[0]!.n, 0);
  // Those who do not have a reading rule do not see the consultation, and do not distinguish it from nonexistent; nor does another tenant.
  assert.deepEqual(await refused(get('por-regiao', null, bia())), [404, 'not_found']);
  assert.deepEqual(await refused(get('por-regiao', null, identityOf(B, 'ana'), B)), [404, 'not_found']);
  // The refusal is on the trail.
  assert.ok((await w.app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'policy.check' AND decision = 'denied' AND resource_id = 'sem-regra'"))).rows[0]!.n >= 1);
});

test('Invalid request: dialect, parameters, repeated or other scope datasets, empty SQL and body out of contract', async () => {
  assert.deepEqual(await refused(save(body({ queryId: 'q-d', dialect: 'ansi-sql' }), 'k-d')), [422, 'capability_unsupported']);
  // Empty SQL is the new query (save before having SQL); null character and SQL above limit remain refused.
  assert.deepEqual(await refused(save(body({ queryId: 'q-s', sql: 'SELECT 1\u0000' }), 'k-s')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(save(body({ queryId: 'q-l', sql: 'x'.repeat(100001) }), 'k-l')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(save(body({ queryId: 'q-r', datasets: [datasetRef(orders.id), datasetRef(orders.id)] }), 'k-r')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(save(body({ queryId: 'q-t', datasets: [datasetRef(orders.id, B)] }), 'k-t')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(save(body({ queryId: 'q-k', datasets: [{ ...datasetRef(orders.id), kind: 'object-type' }] }), 'k-k')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(save({ ...body({ queryId: 'q-x' }), extra: 1 }, 'k-x')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(save({ queryId: 'q-y' }, 'k-y')), [400, 'invalid_schema']);
  const badName = { schema: { columns: [{ name: 'com-hifen', type: 'string', nullable: false }], schemaVersion: 'v1' } };
  assert.deepEqual(await refused(save(body({ queryId: 'q-p', parameters: { ...badName, schemaDigest: digest(badName.schema) } }), 'k-p')), [400, 'invalid_schema']);
  const withParameter = { schema: { columns: [{ name: 'minimo', type: 'decimal', nullable: false, precision: 12, scale: 2 }], schemaVersion: 'v1' } };
  const parametrized = await saved(save(body({ queryId: 'q-ok', sql: `SELECT id FROM "${orders.id}" WHERE amount > $minimo`, parameters: { ...withParameter, schemaDigest: digest(withParameter.schema) } }), 'k-ok'));
  assert.deepEqual(parametrized.parameters.schema.columns.map(column => column.name), ['minimo']);
});

test('POST /v1/queries: QueryRequest turns a run of the truckdb engine with the requested version; the rest is the admission of the execution record', async () => {
  const query = await saved(get('por-regiao'));
  const request = (extra: Partial<QueryRequest> = {}): QueryRequest => ({ query: query.ref, parameters: {}, inputs: [orders.snapshot], budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 }, ...extra });
  const run = (req: unknown, key: string, who = ana()) => w.app.withTenant(A, s => w.queries.run(s, who, req, key, ctx));
  const accepted = await run(request(), 'run-1');
  assert.ok(accepted.ok);
  const { run: created } = accepted.value;
  assert.ok(isValid('Run', created));
  assert.equal(created.state, 'queued');
  const row = (await w.app.withTenant(A, s => s.query('SELECT spec, engine_id FROM fundacao.runs WHERE run_id = $1', [created.ref.id]))).rows[0]!;
  assert.deepEqual([row.engine_id, row.spec.engineCapability, row.spec.principal.subjectId], ['duckdb', 'duckdb', 'ana']);
  assert.deepEqual(row.spec.inputs, [orders.snapshot]);
  assert.equal(row.spec.definitionDigest, (await w.app.withTenant(A, s => getArtifact(s, WS, 'query', 'por-regiao', '1')))!.manifest.digest);
  // Same key and same order returns the same run.
  const again = await run(request(), 'run-1');
  assert.ok(again.ok && again.value.replay && again.value.run.ref.id === created.ref.id);
  // Refusal: dataset which the consultation does not declare (clients), without execution rule, version that does not exist, body outside the contract, request for another type of appeal.
  assert.deepEqual(await refused(run(request({ inputs: [customers.snapshot] }), 'run-2')), [422, 'capability_unsupported']);
  assert.deepEqual(await refused(run(request(), 'run-3', bia())), [403, 'forbidden']);
  assert.deepEqual(await refused(run(request({ query: { ...query.ref, version: '9' } }), 'run-4')), [404, 'not_found']);
  assert.deepEqual(await refused(run({ ...request(), extra: 1 }, 'run-5')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(run(request({ query: { ...query.ref, kind: 'pipeline' } }), 'run-6')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(run(request({ budget: { ...testBudget, memoryBytes: 128 * MiB } }), 'run-7')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(run(request({ parameters: { x: { type: 'string', value: 'y' } } }), 'run-8')), [400, 'invalid_schema']);
});

test('declared parameters accept typed defaults and only publish binding named in artifact', async () => {
  const schema = { schemaVersion: 'v1', columns: [
    { name: 'minimo', type: 'decimal' as const, nullable: false, precision: 12, scale: 2 },
    { name: 'regiao', type: 'string' as const, nullable: false },
  ] };
  const query = await saved(save(body({
    queryId: 'com-default', sql: `SELECT id FROM "${orders.id}" WHERE amount > :minimo AND region = {{regiao}}`,
    parameters: { schema, schemaDigest: digest(schema) }, parameterDefaults: { minimo: { type: 'decimal', value: '10.00' } },
  }), 'k-default'));
  assert.deepEqual(query.parameterDefaults, { minimo: { type: 'decimal', value: '10.00' } });
  const artifact = await w.app.withTenant(A, s => getArtifact(s, WS, 'query', 'com-default', '1'));
  const published = JSON.parse(artifact!.content!);
  assert.deepEqual(published.sql, `SELECT id FROM "${orders.id}" WHERE amount > $minimo AND region = $regiao`);
  assert.equal(published.sql.includes('10.00'), false, 'default is not concatenated in SQL');
  const outcome = await w.app.withTenant(A, s => w.queries.run(s, ana(), {
    query: query.ref, parameters: { regiao: { type: 'string', value: 'sul' } }, inputs: [orders.snapshot], budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 },
  }, 'run-default', ctx));
  assert.ok(outcome.ok);
  const row = (await w.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [outcome.value.run.ref.id]))).rows[0]!;
  assert.deepEqual(row.spec.parameters, { minimo: { type: 'decimal', value: '10.00' }, regiao: { type: 'string', value: 'sul' } });
  const override = await w.app.withTenant(A, s => w.queries.run(s, ana(), {
    query: query.ref, parameters: { minimo: { type: 'decimal', value: '12.50' }, regiao: { type: 'string', value: 'norte' } }, inputs: [orders.snapshot], budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 },
  }, 'run-default-override', ctx));
  assert.ok(override.ok);
  const overridden = (await w.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [override.value.run.ref.id]))).rows[0]!;
  assert.deepEqual(overridden.spec.parameters.minimo, { type: 'decimal', value: '12.50' });
  const run = (parameters: QueryRequest['parameters'], key: string) => w.app.withTenant(A, s => w.queries.run(s, ana(), { query: query.ref, parameters, inputs: [orders.snapshot], budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 } }, key, ctx));
  assert.deepEqual(await refused(run({}, 'run-default-missing')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(run({ regiao: { type: 'integer', value: '1' } }, 'run-default-type')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(run({ regiao: { type: 'string', value: 'sul' }, extra: { type: 'string', value: 'x' } }, 'run-default-extra')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(save(body({ queryId: 'default-precision', sql: `SELECT id FROM "${orders.id}" WHERE amount > :minimo`, parameters: { schema, schemaDigest: digest(schema) }, parameterDefaults: { minimo: { type: 'decimal', value: '1234567890123.00' } } }), 'k-default-precision')), [400, 'invalid_schema']);
  assert.deepEqual(await refused(save(body({ queryId: 'parametro-desconhecido', sql: `SELECT id FROM "${orders.id}" WHERE region = :fora`, parameters: { schema, schemaDigest: digest(schema) } }), 'k-parametro-desconhecido')), [400, 'invalid_schema']);
  const v2 = await saved(version('com-default', body({ queryId: 'com-default', sql: `SELECT id FROM "${orders.id}" WHERE amount > :minimo AND region = {{regiao}}`, parameters: { schema, schemaDigest: digest(schema) }, parameterDefaults: { minimo: { type: 'decimal', value: '11.00' } } }), 1, 'k-default-v2'));
  assert.deepEqual([v2.lastEditedBy, v2.lastEditedAt?.endsWith('Z'), v2.sql], ['ana', true, `SELECT id FROM "${orders.id}" WHERE amount > :minimo AND region = {{regiao}}`]);
});

test('query id that already belongs to another artifact (of any kind): 409 clean, no consultation or half artifact', async () => {
  const ctxA = adminContext(A, WS);
  await w.app.withTenant(A, s => publishFunction(s, ctxA, WS, { id: 'ja-existe', source: ['def main(p, s):', '    return 1', ''].join(String.fromCharCode(10)) }));
  assert.deepEqual(await refused(save(body({ queryId: 'ja-existe' }), 'k-colide')), [409, 'revision_conflict']);
  assert.equal((await w.app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM transformacao.queries WHERE query_id = 'ja-existe'"))).rows[0]!.n, 0);
  assert.equal((await w.app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM fundacao.artifacts WHERE artifact_id = 'ja-existe' AND kind = 'query'"))).rows[0]!.n, 0);
  // The "no parameters" contract is only valid with the type expected: the name reserved with another type is invalid parameter.
  const wrong = { schema: { columns: [{ name: 'sem_parametros', type: 'string', nullable: true }], schemaVersion: 'v1' } };
  assert.deepEqual(await refused(save(body({ queryId: 'q-reservado', parameters: { ...wrong, schemaDigest: digest(wrong.schema) } }), 'k-reservado')), [400, 'invalid_schema']);
});

test('labels/types of parameters versioned: CAS, Restore, tenant/ACL and outside the executable artifact',async()=>{
 const schema={schemaVersion:'v1',columns:[{name:'minimum',type:'integer' as const,nullable:false}]},request=body({queryId:'parameter-labels',sql:`SELECT id FROM "${orders.id}" WHERE id > :minimum`,parameters:{schema,schemaDigest:digest(schema)},parameterDefaults:{minimum:{type:'integer',value:'2'}},parameterLabels:{minimum:'Minimum order'}});
 const first=await saved(save(request,'labels-create'));assert.deepEqual(first.parameterLabels,{minimum:'Minimum order'});assert.deepEqual((await saved(get(first.ref.id))).parameterLabels,first.parameterLabels);
 const content=await w.app.withTenant(A,s=>getArtifact(s,WS,'query',first.ref.id,'1'));assert.ok(content);
 assert.equal(JSON.stringify(content).includes('Minimum order'),false,'label doesn\'t go to the engine');
 const next=await saved(version(first.ref.id,{...request,parameterLabels:{minimum:'Changed label'}},1,'labels-version'));assert.equal(next.revision,2);assert.deepEqual((await saved(get(first.ref.id,'1'))).parameterLabels,first.parameterLabels);
 assert.deepEqual(await refused(version(first.ref.id,request,1,'labels-stale')),[409,'revision_conflict']);assert.deepEqual(await refused(save({...request,queryId:'labels-unknown',parameterLabels:{unknown:'Hidden'}},'labels-unknown')),[400,'invalid_schema']);
 assert.deepEqual(await refused(get(first.ref.id,null,bia())),[404,'not_found']);assert.deepEqual(await refused(get(first.ref.id,null,identityOf(B,'ana'),B)),[404,'not_found']);
 const restored=await saved(w.app.withTenant(A,s=>w.queries.restoreVersion(s,ana(),first.ref.id,'1',2,'labels-restore',ctx)));assert.deepEqual(restored.parameterLabels,first.parameterLabels);assert.deepEqual(restored.parameters.schema,schema);
});

test('Versioned views: round-trip/CAS/Restore/ACL, configuration without data outside the artifact',async()=>{
 const visualizations=[{id:'amount-chart',title:'Amount by region',kind:'bar',mapping:{x:'region',y:['amount']}}],request=body({queryId:'query-visualizations',visualizations});
 const first=await saved(save(request,'visualizations-create'));assert.deepEqual(first.visualizations,visualizations);assert.deepEqual((await saved(get(first.ref.id))).visualizations,visualizations);
 const artifact=await w.app.withTenant(A,s=>getArtifact(s,WS,'query',first.ref.id,'1'));assert.ok(artifact);assert.equal(artifact.content!.includes('Amount by region'),false);
 const second=await saved(version(first.ref.id,{...request,visualizations:[]},1,'visualizations-remove'));assert.equal(second.visualizations,undefined);assert.deepEqual((await saved(get(first.ref.id,'1'))).visualizations,visualizations);
 assert.deepEqual(await refused(version(first.ref.id,request,1,'visualizations-stale')),[409,'revision_conflict']);assert.deepEqual(await refused(get(first.ref.id,null,bia())),[404,'not_found']);assert.deepEqual(await refused(get(first.ref.id,null,identityOf(B,'ana'),B)),[404,'not_found']);
 assert.deepEqual(await refused(save({...request,queryId:'visualizations-duplicate',visualizations:[...visualizations,...visualizations]},'visualizations-duplicate')),[400,'invalid_schema']);assert.deepEqual(await refused(save({...request,queryId:'visualizations-rows',visualizations:[{...visualizations[0],rows:[['private']]}]},'visualizations-rows')),[400,'invalid_schema']);
 const restored=await saved(w.app.withTenant(A,s=>w.queries.restoreVersion(s,ana(),first.ref.id,'1',2,'visualizations-restore',ctx)));assert.deepEqual(restored.visualizations,visualizations);
});

test('new query is born saved without SQL (as in reference): reads and versiones, but does not run until you have SQL', async () => {
  const empty = await saved(save({ queryId: 'nova-vazia', sql: '', dialect: 'duckdb', parameters: null, datasets: [] }, 'k-vazia'));
  assert.equal(empty.sql, '');
  assert.equal(empty.ref.version, '1');
  assert.equal((await saved(get('nova-vazia'))).sql, '');
  const run = (key: string) => w.app.withTenant(A, s => w.queries.run(s, ana(), { query: empty.ref, parameters: {}, budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 } }, key, ctx));
  assert.deepEqual(await refused(run('run-vazia')), [400, 'invalid_schema']);
  const filled = await saved(version('nova-vazia', { queryId: 'nova-vazia', sql: sql.replace('ORDERS', orders.id), dialect: 'duckdb', parameters: null, datasets: [datasetRef(orders.id)] }, 1, 'k-vazia-2'));
  assert.equal(filled.ref.version, '2');
  const accepted = await w.app.withTenant(A, s => w.queries.run(s, ana(), { query: filled.ref, parameters: {}, inputs: [orders.snapshot], budget: { ...testBudget, memoryBytes: 256 * MiB, outputBytes: 65_536 } }, 'run-cheia', ctx));
  assert.ok(accepted.ok);
});
