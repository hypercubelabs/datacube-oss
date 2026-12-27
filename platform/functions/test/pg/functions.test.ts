// Functions on ontology (DAT-120) from end to end: Real API (Fastify + IdP test), Real PostgreSQL with the ontology of projected fixture and the rules of access
// SEC-02, real execution service and, in the race with Docker, the production dispatcher running the runtimes python-3.12-data and node-22 (DAT-110).
//   Ana reads Order (only BR, without orderedAt) and Customer without creditLimit and contactEmail; cid reads Whole Customer and no Order; mocks nothing.
// Docker proof needs images by digest and libraries (DATACUBE_PYTHON_DATA_LIBS): runs with DATACUBE_DOCKER_TESTS=functions or on the disposable machine.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {readFileSync} from 'node:fs';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createRunsService, createWorkScanner, noPublication, registerArtifact,registerEngine,registerComputePool, registerRuntimeVersion } from '@datacube/runs';
import type { RunsService } from '@datacube/runs';
import { seedCatalogEngine, adminContext, manifestFor, refOf } from '@datacube/runs/testing';
import { isValid, digest } from '@datacube/contracts-ts';
import { buildApp } from '../../../api/src/index.ts';
import { A, WS, buildWorld } from '../../../ontology/test/pg/world.ts';
import type { World } from '../../../ontology/test/pg/world.ts';
import { seedAccess } from '../../../ontology/test/pg/access.ts';
import { createFunctionPublisher, createFunctionResultSink,createFunctionParameters } from '../../src/index.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { createDockerProxy } from '../../../../workers/dispatcher/src/docker-proxy.ts';
import { createDockerClient } from '../../../../workers/dispatcher/src/docker-client.ts';
import { dockerSandbox } from '../../../../workers/dispatcher/src/sandbox.ts';
import { loadProfiles, libsDirsFromEnv } from '../../../../workers/dispatcher/src/profiles.ts';

const root=fileURLToPath(new URL('../../../../',import.meta.url));
const actor = { subjectId: 'svc-dispatcher', workerId: 'dc-dat120-tests' };
let w: World, runs: RunsService, idp: TestIdp, api: ReturnType<typeof buildApp>;
const unexpected: unknown[] = [];
const admin = () => adminContext(A, WS);

before(async () => {
  w = await buildWorld();
  await w.seedDatasets(A);
  await w.seedTypes(A);
  await w.project(A);
  await seedAccess(w, A);
  idp = await TestIdp.start();
  const policy = { versionKey: w.policyKey };
  runs = createRunsService({ policy, publisher: createFunctionPublisher(noPublication, policy,w.ontology), config: { tenantMaxPendingRuns: 40, tenantMaxActiveRuns: 2 } });
  api = buildApp({ context: { readiness: [], db: w.app, runs, security: { identity: createIdentityService({ config: idp.config() }), catalog: w.catalog, ontology: w.ontology, policy, search: w.search } }, onError: e => unexpected.push(e) });
  await w.run(A, async s => {
    for (const subjectId of ['ana', 'cid', 'zoe']) await grantMembership(s, admin(), { workspaceId: WS, subjectId, subjectKind: 'human', groups: [] });
    await grantMembership(s, admin(), { workspaceId: WS, subjectId: actor.subjectId, subjectKind: 'service', groups: [] });
    for (const engine of ['python-data','node-22']) {
      await seedCatalogEngine(s, admin(), WS, engine);
      for (const id of ['ana','cid']) await publishPolicy(s,admin(),{policyId:id+'-pool-'+engine,workspaceId:WS,subject:{kind:'human',id},resource:{kind:'compute_pool',id:'pool-'+engine},operations:['read','execute']});
    }
    await publishPolicy(s, admin(), { policyId: 'ana-create-functions', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'function' }, operations: ['create'] });
  });
});
after(async () => { await api?.close(); await idp?.stop(); await w?.close(); assert.deepEqual(unexpected, []); });

async function call(method: 'GET' | 'POST', url: string, who: string, body?: unknown, headers: Record<string, string> = {},delegate?:string) {
  const token = await idp.token({ sub: who, tenant: A, workspace: WS, scope: 'datacube.read',...(delegate?{actor:delegate}:{}) });
  const response = await api.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { payload: JSON.stringify(body) }) });
  return { status: response.statusCode, body: response.body ? JSON.parse(response.body) : null, headers: response.headers };
}
const head = (key: string, revision?: number) => ({ 'idempotency-key': key, ...(revision === undefined ? {} : { 'if-match': `"${revision}"` }) });
const object = (objectId: string) => ({ type: 'object', objectId });

// Python (python-3.12-data): order summary with client connected; it says if creditLimit has arrived and uses pandas to prove runtime.
const pythonSource = `import pandas as pd

def resumo(pedido):
    cliente = pedido['links']['customerId'][0]
    print('lendo', pedido['objectId'])
    serie = pd.Series([float(pedido['properties']['amount'])])
    return f"{pedido['objectId']}|{cliente['properties']['name']}|{int(serie.sum())}|{'creditLimit' in cliente['properties']}|{'orderedAt' in pedido['properties']}"
`;
const pythonDraft = { runtime: 'python-3.12-data@1', entrypoint: 'resumo', source: pythonSource, parameters: [{ name: 'pedido', type: 'object', objectType: 'order', links: ['customerId'] }], output: { type: 'string' } };
// TypeScript (node-22): properties of the customer who calls sees.
const tsSource = `console.log('modulo carregado');
interface Cliente { objectId: string; properties: Record<string, unknown> }
export function campos(cliente: Cliente, prefixo: string): string[] {
  console.log('cliente', cliente.objectId);
  return Object.keys(cliente.properties).sort().map((k: string) => prefixo + k);
}
`;
const tsDraft = { runtime: 'node-22@1', entrypoint: 'campos', source: tsSource, parameters: [{ name: 'cliente', type: 'object', objectType: 'customer' }, { name: 'prefixo', type: 'string' }], output: { type: 'list', itemType: 'string' } };

async function createFunction(apiName: string, language: 'python' | 'typescript') {
  const created = await call('POST', '/v1/ontology-functions', 'ana', { apiName, displayName: `Função ${apiName}`, language }, head(`create-${apiName}`));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body;
}
async function publish(id: string, revision: number, version: string, draft: object, key = `pub-${id}-${version}`) {
  return call('POST', `/v1/ontology-functions/${id}/versions`, 'ana', { version, ...draft }, head(key, revision));
}

test('Function: idempotent creation, immutable published version with If-Match, runtime by explicit version, RLS forced', async () => {
  const fn = await createFunction('resumo', 'python');
  assert.ok(isValid('OntologyFunction', fn));
  assert.deepEqual([fn.id, fn.revision, fn.latestVersion, fn.ownerSubjectId], ['ofn-resumo', 1, null, 'ana']);
  assert.deepEqual((await call('POST', '/v1/ontology-functions', 'ana', { apiName: 'resumo', displayName: 'Função resumo', language: 'python' }, head('create-resumo'))).body, fn, 'same key returns the same receipt');
  assert.equal((await call('POST', '/v1/ontology-functions', 'ana', { apiName: 'resumo', displayName: 'Outra', language: 'python' }, head('create-resumo-2'))).status, 409);
  assert.equal((await call('POST', '/v1/ontology-functions', 'zoe', { apiName: 'daZoe', displayName: 'Zoe', language: 'python' }, head('zoe'))).status, 403);
  assert.equal((await call('GET', `/v1/ontology-functions/${fn.id}`, 'zoe')).status, 404, 'without reading, Function does not exist');
  // Runtime without a mobile tag, other language or outside the catalog: refused.
  for (const runtime of ['python-3.12-data', 'node-22@1', 'python-3.12-data@99']) assert.equal((await publish(fn.id, 1, '1.0.0', { ...pythonDraft, runtime }, `bad-${runtime}`)).status, runtime === 'python-3.12-data' ? 400 : 422, runtime);
  assert.equal((await call('POST', `/v1/ontology-functions/${fn.id}/versions`, 'ana', { version: '1.0.0', ...pythonDraft }, { 'idempotency-key': 'no-if-match' })).status, 400, 'publish requires If-Match');
  const published = await publish(fn.id, 1, '1.0.0', pythonDraft);
  assert.equal(published.status, 201, JSON.stringify(published.body));
  assert.deepEqual((await publish(fn.id, 1, '1.0.0', pythonDraft)).body, published.body, 'same key returns the same version');
  const v1 = (await call('GET', `/v1/ontology-functions/${fn.id}/versions/1.0.0`, 'ana')).body;
  assert.ok(isValid('OntologyFunctionVersion', v1));
  assert.deepEqual([v1.runtime, v1.language, v1.publishedBy], ['python-3.12-data@1', 'python', 'ana']);
  const head2 = await call('GET', `/v1/ontology-functions/${fn.id}`, 'ana');
  assert.deepEqual([head2.body.revision, head2.body.latestVersion, head2.headers.etag], [2, '1.0.0', '"2"']);
  // Resume the same version, return to a minor or use old revision: 409. The published version remains the same.
  assert.equal((await publish(fn.id, 2, '1.0.0', { ...pythonDraft, source: 'def resumo(pedido):\n    return "outro"\n' }, 'again')).status, 409);
  assert.equal((await publish(fn.id, 2, '0.9.0', pythonDraft)).status, 409);
  assert.equal((await publish(fn.id, 1, '1.1.0', pythonDraft, 'stale')).status, 409);
  assert.deepEqual((await call('GET', `/v1/ontology-functions/${fn.id}/versions/1.0.0`, 'ana')).body, v1);
  await assert.rejects(w.run(A, s => s.query("UPDATE ontologia.function_versions SET document = document || '{\"entrypoint\":\"x\"}'")), /permission denied/);
  await assert.rejects(w.run(A, s => s.query('DELETE FROM ontologia.function_versions')), /permission denied/);
  // The runtime fixed by the published version cannot be removed (link in fundacao.runtime_bindings).
  const bound = (await w.testDb.admin.query("SELECT runtime_name, runtime_version FROM fundacao.runtime_bindings WHERE definition_id = 'ofn-resumo' AND definition_version = 'v1.0.0'")).rows;
  assert.deepEqual(bound, [{ runtime_name: 'python-3.12-data', runtime_version: '1' }]);
  const rls = (await w.testDb.admin.query("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class JOIN pg_namespace n ON n.oid = relnamespace WHERE n.nspname = 'ontologia' AND relname IN ('functions', 'function_versions', 'function_executions')")).rows;
  assert.equal(rls.length, 3);
  assert.ok(rls.every(r => r.relrowsecurity && r.relforcerowsecurity));
  assert.equal((await w.run('tenant-b', s => s.query('SELECT * FROM ontologia.functions'))).rowCount, 0);
  const audit = (await w.testDb.admin.query("SELECT operation FROM fundacao.audit WHERE resource_kind = 'function' AND resource_id = 'ofn-resumo' ORDER BY occurred_at")).rows.map(r => r.operation);
  assert.ok(audit.includes('ontology_function.create') && audit.includes('ontology_function.publish'), JSON.stringify(audit));
});

test('execution: objects read as calling (no property), private draft test, Idempotency-Key without duplicate', async () => {
  const fn = (await call('GET', '/v1/ontology-functions/ofn-resumo', 'ana')).body;
  const execute = (who: string, body: object, key: string) => call('POST', `/v1/ontology-functions/${fn.id}/executions`, who, body, head(key, fn.revision));
  const excessive={cpuMillis:10001,memoryBytes:256*1024**2,timeoutSeconds:30,inputBytes:262144,outputBytes:262144,egressHosts:[],maxCalls:0};
  assert.equal((await execute('ana',{mode:'call',arguments:{pedido:object('order:PED-1003')},budget:excessive},'over-function-budget')).status,429,'request can only reduce the ceiling of Function');
  const first = await execute('ana', { mode: 'call', arguments: { pedido: object('order:PED-1003') } }, 'exec-ana-1');
  assert.equal(first.status, 202, JSON.stringify(first.body));
  assert.ok(isValid('OntologyFunctionExecution', first.body));
  assert.deepEqual([first.body.state, first.body.version, first.body.runtime, first.headers.location], ['running', '1.0.0', 'python-3.12-data@1', `/v1/ontology-function-executions/${first.body.id}`]);
  // What goes to the sandbox: the order and the client connected with the properties that ana reads. creditLimit, contactEmail and orderedAt do not exist.
  const spec = (await w.testDb.admin.query('SELECT spec FROM fundacao.runs WHERE run_id = $1', [first.body.run.id])).rows[0]!.spec;
  const args=JSON.parse(spec.parameters.__datacube_args.value);
  assert.deepEqual(args.pedido,{type:'object',objectId:'order:PED-1003'});
  assert.ok(!JSON.stringify(spec).includes('Cliente Beta'),'properties not persisted in spec');
  const engineDigest = (await w.testDb.admin.query("SELECT capabilities->>'runtimeDigest' AS d FROM fundacao.engines WHERE engine_id = 'python-data'")).rows[0]!.d;
  assert.equal(spec.runtimeDigest, engineDigest, 'run is stuck to python-3.12-data@1 digest');
  // Same key: same execution, no other run.
  const again = await execute('ana', { mode: 'call', arguments: { pedido: object('order:PED-1003') } }, 'exec-ana-1');
  assert.equal(again.body.id, first.body.id);
  const count = async () => Number((await w.testDb.admin.query("SELECT count(*) AS n FROM fundacao.runs WHERE engine_id = 'python-data'")).rows[0]!.n);
  assert.equal(await count(), 1);
  // Request outside the line filter of ana (AR): 404 without telling if it exists. cid does not read Order: 404 either (and does not even read Function).
  assert.equal((await execute('ana', { mode: 'call', arguments: { pedido: object('order:PED-1005') } }, 'exec-ana-ar')).status, 404);
  assert.equal((await execute('cid', { mode: 'call', arguments: { pedido: object('order:PED-1003') } }, 'exec-cid')).status, 404);
  assert.equal(await count(), 1);
  // The execution is receipt of the caller: only ana sees it.
  assert.equal((await call('GET', `/v1/ontology-function-executions/${first.body.id}`, 'ana')).status, 200);
  assert.equal((await call('GET', `/v1/ontology-function-executions/${first.body.id}`, 'cid')).status, 404);
  // Draft test (Live Preview): requires writing; the trial version does not appear among published ones or can be called.
  const draft = await execute('ana', { mode: 'test', draft: { ...pythonDraft, source: pythonSource.replace('print(', 'print("rascunho", ') }, arguments: { pedido: object('order:PED-1001') } }, 'test-ana-1');
  assert.equal(draft.status, 202, JSON.stringify(draft.body));
  assert.deepEqual([draft.body.mode, draft.body.version], ['test', null]);
  assert.equal((await call('GET', `/v1/ontology-function-executions/${draft.body.id}`, 'cid')).status, 404);
  assert.deepEqual((await call('GET', `/v1/ontology-functions/${fn.id}/versions`, 'ana')).body.items.map((v: { version: string }) => v.version), ['1.0.0']);
  await w.run(A, s => publishPolicy(s, admin(), { policyId: 'cid-reads-resumo', workspaceId: WS, subject: { kind: 'human', id: 'cid' }, resource: { kind: 'function', id: fn.id }, operations: ['read', 'execute'] }));
  assert.equal((await execute('cid', { mode: 'test', draft: pythonDraft, arguments: { pedido: object('order:PED-1003') } }, 'test-cid')).status, 403, 'who only executes does not test draft');
  const previewSpec=(await w.testDb.admin.query('SELECT spec FROM fundacao.runs WHERE run_id=$1',[draft.body.run.id])).rows[0]!.spec;
  const privateRef={tenantId:A,workspaceId:WS,kind:'function',id:fn.id,version:(await w.testDb.admin.query('SELECT artifact_version FROM ontologia.function_executions WHERE execution_id=$1',[draft.body.id])).rows[0]!.artifact_version};
  for(const who of ['ana','cid']){
    const bypass=await call('POST','/v1/runs',who,{definition:privateRef,runtime:previewSpec.runtime,inputs:[],parameters:previewSpec.parameters,budget:previewSpec.budget},head('preview-bypass-'+who));
    assert.equal(bypass.status,404,JSON.stringify(bypass.body));
  }
});

test('Real Docker: Python and TypeScript read objects and links as you call; revocation is valid on next call; crashed memory and CPU fail without receipt', { timeout: 900_000 }, async () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const profiles = loadProfiles(root, {libsDirs: libsDirsFromEnv(process.env)});
  for (const engine of ['python-sandbox', 'node-22']) assert.ok(profiles.some(p => p.engineId === engine), `${engine} engine not available (libraries?)`);
  const proxy = createDockerProxy({ upstream: { socketPath: process.env.DATACUBE_DOCKER_SOCKET ?? (process.platform==='win32'?'//./pipe/docker_engine':'/var/run/docker.sock') }, profiles });
  const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 });
  const scanner = createWorkScanner({ connectionString: w.testDb.systemUrl });
  const events: unknown[] = [];
  const sink = createFunctionResultSink({ db: w.app, subject: actor.subjectId, runs });
  let sandboxCalls=0;
  const sandbox=dockerSandbox(createDockerClient(endpoint));
  const dispatcher = createDispatcher({ db: w.app, runs, scanner, secrets: null, profiles, sandbox: async args=>{sandboxCalls++;return sandbox(args);}, actor, maxParallel: 1,functionParameters:createFunctionParameters({db:w.app,subject:actor.subjectId,ontology:w.ontology,policy:{versionKey:w.policyKey}}), results: sink, log: event => events.push(event) });
  const drain = async () => { for (let n = 0; n < 6; n++) { await dispatcher.tick(); await dispatcher.idle(); } };
  const result = async (who: string, id: string) => (await call('GET', `/v1/ontology-function-executions/${id}`, who)).body;
  try {
    // Python: What was left pending from the previous test (called and draft) now runs.
    await drain();
    const pending = (await w.testDb.admin.query("SELECT execution_id, subject_id, mode FROM ontologia.function_executions WHERE function_id = 'ofn-resumo' ORDER BY created_at")).rows;
    const call1 = await result('ana', pending.find(r => r.mode === 'call')!.execution_id);
    assert.equal(call1.state, 'succeeded', JSON.stringify({ call1, events }));
    assert.deepEqual(call1.result, { type: 'string', value: { type: 'string', value: 'order:PED-1003|Cliente Beta|22000|False|False' } });
    assert.deepEqual(call1.logs, ['lendo order:PED-1003']);
    assert.ok(call1.usage.outputBytes > 0 && call1.finishedAt);
    assert.ok(call1.usage.cpuMillisObserved>0&&call1.usage.maxProcessResidentBytes>0);
    const preview = await result('ana', pending.find(r => r.mode === 'test')!.execution_id);
    assert.equal(preview.state, 'succeeded', JSON.stringify(preview));
    assert.deepEqual(preview.logs, ['rascunho lendo order:PED-1001']);
    // History of 0010: does not have the original IDs that allow revalidating the data.
    await w.testDb.admin.query(`INSERT INTO ontologia.function_executions(tenant_id,workspace_id,execution_id,function_id,subject_id,mode,version,artifact_version,run_id,spec_digest,output_type,document,outputs)
      SELECT tenant_id,workspace_id,'ofx-legacy-no-ids',function_id,subject_id,mode,version,artifact_version,run_id,spec_digest,output_type,document,outputs FROM ontologia.function_executions WHERE execution_id=$1`,[pending.find(r=>r.mode==='call')!.execution_id]);
    assert.equal((await call('GET','/v1/ontology-function-executions/ofx-legacy-no-ids','ana')).status,404);

    // TypeScript (node-22): ana does not see creditLimit or contactEmail; cid sees the entire client.
    const ts = await createFunction('campos', 'typescript');
    const pub = await publish(ts.id, 1, '1.0.0', tsDraft);
    assert.equal(pub.status, 201, JSON.stringify(pub.body));
    await w.run(A, s => publishPolicy(s, admin(), { policyId: 'cid-campos', workspaceId: WS, subject: { kind: 'human', id: 'cid' }, resource: { kind: 'function', id: ts.id }, operations: ['read', 'execute'] }));
    const run = async (who: string, key: string, customer = 'customer:C-002') => {
      const reply = await call('POST', `/v1/ontology-functions/${ts.id}/executions`, who, { mode: 'call', arguments: { cliente: object(customer), prefixo: { type: 'string', value: 'c.' } } }, head(key, 2));
      return reply;
    };
    const byAna = await run('ana', 'ts-ana'), byCid = await run('cid', 'ts-cid');
    assert.deepEqual([byAna.status, byCid.status], [202, 202]);
    await drain();
    const values = (e: { result: { values: Array<{ value: string }> } }) => e.result.values.map(v => v.value);
    const anaDone = await result('ana', byAna.body.id), cidDone = await result('cid', byCid.body.id);
    assert.equal(anaDone.state, 'succeeded', JSON.stringify({ anaDone, events }));
    assert.deepEqual(values(anaDone), ['c.customerId', 'c.name', 'c.region', 'c.segment']);
    assert.deepEqual(values(cidDone), ['c.contactEmail', 'c.creditLimit', 'c.customerId', 'c.name', 'c.region', 'c.segment']);
    assert.deepEqual(cidDone.logs, ['modulo carregado','cliente customer:C-002']);
    assert.ok(cidDone.usage.cpuMillisObserved>0&&cidDone.usage.maxProcessResidentBytes>0,'use measured by supervisor Node');
    const logged=await call('POST',`/v1/ontology-functions/${ts.id}/executions`,'ana',{mode:'test',draft:{...tsDraft,source:"console.log('x'.repeat(1200)); for(let n=0;n<120;n++)console.log('log'); export function campos(){return []}"},arguments:{cliente:object('customer:C-002'),prefixo:{type:'string',value:''}}},head('logs-before-body',2));
    assert.equal(logged.status,202,JSON.stringify(logged.body));await drain();
    const logResult=await result('ana',logged.body.id);assert.equal(logResult.state,'succeeded',JSON.stringify(logResult));assert.equal(logResult.logs.length,100);assert.equal(logResult.logs[0].length,1000);assert.equal(logResult.logsTruncated,true);

    // Tess: the function receives the intersection; the service does not expand Ana's reading.
    await w.run(A,async s=>{
      await grantMembership(s,admin(),{workspaceId:WS,subjectId:'svc-tess',subjectKind:'service',groups:[]});
      for(const [kind,id,operations,allowedColumns] of [['function',ts.id,['read','execute'],[]],['object-type','customer',['read'],['customerId','name']],['engine','node-22',['read'],[]],['compute_pool','pool-node-22',['read','execute'],[]]] as const)
        await publishPolicy(s,admin(),{policyId:'tess-'+kind,workspaceId:WS,subject:{kind:'service',id:'svc-tess'},resource:{kind,id},operations:[...operations],allowedColumns:[...allowedColumns]});
    });
    const delegated=await call('POST',`/v1/ontology-functions/${ts.id}/executions`,'ana',{mode:'call',arguments:{cliente:object('customer:C-002'),prefixo:{type:'string',value:'t.'}}},head('tess-call',2),'svc-tess');
    assert.equal(delegated.status,202,JSON.stringify(delegated.body));await drain();
    const delegatedDone=await call('GET',`/v1/ontology-function-executions/${delegated.body.id}`,'ana',undefined,{},'svc-tess');
    assert.deepEqual(values(delegatedDone.body),['t.customerId','t.name']);
    assert.equal((await call('GET',`/v1/ontology-function-executions/${delegated.body.id}`,'ana')).status,404,'receipt can\'t change the deputy');
    // Revoking the data after admission prevents you from delivering it to the sandbox.
    const dataRevoked=await run('cid','ts-data-revoked');assert.equal(dataRevoked.status,202);
    const beforeRevocation=sandboxCalls;
    await w.run(A,s=>publishPolicy(s,admin(),{policyId:'cid-customer-read',workspaceId:WS,subject:{kind:'human',id:'cid'},resource:{kind:'object-type',id:'customer'},operations:['read'],allowedColumns:['customerId','name','segment','region','creditLimit','contactEmail'],expiresAt:new Date(0)}));
    await drain();
    const stopped=(await w.testDb.admin.query('SELECT state,receipt FROM fundacao.runs WHERE run_id=$1',[dataRevoked.body.run.id])).rows[0]!;
    assert.notEqual(stopped.state,'succeeded');assert.equal(stopped.receipt,null);
    assert.equal(sandboxCalls,beforeRevocation,'revocation before the worker prevents sandbox');
    await w.run(A,s=>publishPolicy(s,admin(),{policyId:'cid-customer-read',workspaceId:WS,subject:{kind:'human',id:'cid'},resource:{kind:'object-type',id:'customer'},operations:['read'],allowedColumns:['customerId','name','segment','region','creditLimit','contactEmail']}));

    // Repeal: the cid rule expires; the next call is already refused (no new run).
    await w.run(A, s => publishPolicy(s, admin(), { policyId: 'cid-campos', workspaceId: WS, subject: { kind: 'human', id: 'cid' }, resource: { kind: 'function', id: ts.id }, operations: ['read', 'execute'], expiresAt: new Date(0) }));
    assert.equal((await run('cid', 'ts-cid-2')).status, 404);
    assert.equal((await call('GET', `/v1/ontology-function-executions/${byCid.body.id}`, 'cid')).status, 200, 'the receipt of the call that already happened remains the one you called');

    // Repeal between admission and commit: the commit confers the policy again and does not give a successful receipt.
    await w.run(A, s => publishPolicy(s, admin(), { policyId: 'cid-campos-2', workspaceId: WS, subject: { kind: 'human', id: 'cid' }, resource: { kind: 'function', id: ts.id }, operations: ['read', 'execute'] }));
    const late = await run('cid', 'ts-cid-3');
    assert.equal(late.status, 202);
    await w.run(A, s => publishPolicy(s, admin(), { policyId: 'cid-campos-2', workspaceId: WS, subject: { kind: 'human', id: 'cid' }, resource: { kind: 'function', id: ts.id }, operations: ['read', 'execute'], expiresAt: new Date(0) }));
    await drain();
    const lateRun = (await w.testDb.admin.query('SELECT state, receipt FROM fundacao.runs WHERE run_id = $1', [late.body.run.id])).rows[0]!;
    assert.notEqual(lateRun.state, 'succeeded');
    assert.equal(lateRun.receipt, null);

    // Memory (Python, 256 MiB from budget) and CPU (TypeScript, 10 s): quota_exceeded failed, no result and no receipt.
    const hungry = await createFunction('faminta', 'python');
    assert.equal((await publish(hungry.id, 1, '1.0.0', { runtime: 'python-3.12-data@1', entrypoint: 'faminta', source: 'import numpy\n\ndef faminta(n):\n    a = numpy.ones((n, 1024, 1024))\n    return float(a.sum())\n', parameters: [{ name: 'n', type: 'integer' }], output: { type: 'double' } })).status, 201);
    const loop = await createFunction('laco', 'typescript');
    assert.equal((await publish(loop.id, 1, '1.0.0', { runtime: 'node-22@1', entrypoint: 'laco', source: 'export function laco(): number { for (;;) {} }', parameters: [], output: { type: 'integer' } })).status, 201);
    const oom = await call('POST', `/v1/ontology-functions/${hungry.id}/executions`, 'ana', { mode: 'call', arguments: { n: { type: 'integer', value: '64' } } }, head('oom', 2));
    const cpu = await call('POST', `/v1/ontology-functions/${loop.id}/executions`, 'ana', { mode: 'call', arguments: {} }, head('cpu', 2));
    assert.deepEqual([oom.status, cpu.status], [202, 202], JSON.stringify([oom.body, cpu.body]));
    await drain();
    for (const e of [oom, cpu]) {
      const done = await result('ana', e.body.id);
      assert.deepEqual([done.state, done.failure?.code, done.result], ['failed', 'quota_exceeded', null], JSON.stringify({ done, events }));
      assert.ok(done.finishedAt && done.usage.durationMillis > 0, 'failure saves real time without producing receipt');
      assert.equal((await w.testDb.admin.query('SELECT receipt FROM fundacao.runs WHERE run_id = $1', [e.body.run.id])).rows[0]!.receipt, null);
    }
    const timed=await call('POST','/v1/ontology-functions/ofn-resumo/executions','ana',{mode:'test',draft:{...pythonDraft,source:'def resumo(pedido):\n import time\n time.sleep(10)\n return "late"'},arguments:{pedido:object('order:PED-1001')},budget:{cpuMillis:1000,memoryBytes:256*1024**2,timeoutSeconds:1,inputBytes:262144,outputBytes:262144,egressHosts:[],maxCalls:0}},head('wall-time',2));
    assert.equal(timed.status,202,JSON.stringify(timed.body));await drain();
    const timedDone=await result('ana',timed.body.id);assert.deepEqual([timedDone.state,timedDone.failure?.code,timedDone.result],['failed','lease_expired',null]);
    assert.equal((await w.testDb.admin.query('SELECT receipt FROM fundacao.runs WHERE run_id=$1',[timed.body.run.id])).rows[0]!.receipt,null);

    // Function error (exception) is execution failure with the message in log, not a success.
    const broken = await call('POST', '/v1/ontology-functions/ofn-resumo/executions', 'ana', { mode: 'test', draft: { ...pythonDraft, source: 'def resumo(pedido):\n    raise ValueError("sem dados")\n' }, arguments: { pedido: object('order:PED-1001') } }, head('broken', 2));
    await drain();
    const brokenDone = await result('ana', broken.body.id);
    assert.deepEqual([brokenDone.state, brokenDone.failure?.code, brokenDone.logs.at(-1)], ['failed', 'function_error', 'ValueError: sem dados']);
    // DAT-125: Owner metrics from real runs, without relying on polling from
    // other users or returning argumentos/resultados to aggregates.
    const stats = await call('GET', '/v1/ontology-functions/ofn-resumo/insights', 'ana');
    assert.equal(stats.status, 200, JSON.stringify(stats.body));
    assert.ok(stats.body.successfulRuns >= 2, JSON.stringify(stats.body));
    assert.ok(stats.body.failedRuns >= 2, JSON.stringify(stats.body));
    assert.ok(stats.body.p95DurationMillis > 0, JSON.stringify(stats.body));
    assert.equal(stats.body.daily.reduce((n:number,d:{successfulRuns:number})=>n+d.successfulRuns,0),stats.body.successfulRuns);
    assert.equal(call1.usage.objectsRead, 2);
    assert.equal(anaDone.usage.objectsRead, 1);
    assert.equal((await call('GET', '/v1/ontology-functions/ofn-resumo/insights', 'zoe')).status, 404);
    assert.ok(!JSON.stringify(stats.body).includes('Cliente Beta'));
  } finally { await dispatcher.idle(); await scanner.close(); await proxy.close(); }
});
