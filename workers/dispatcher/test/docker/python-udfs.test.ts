// DAT-110: Authenticated HTTP, PostgreSQL and actual Docker sandbox; no simulated banco/motor.
import test, {before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createTestDb} from '../../../../platform/db/test/pg/helpers.ts';
import {createCatalogService,ensureWorkspaceHome} from '../../../../platform/catalog/src/index.ts';
import {createIdentityService,grantMembership} from '../../../../platform/identity/src/index.ts';
import {TestIdp} from '../../../../platform/identity/src/testing.ts';
import {publishPolicy} from '../../../../platform/policy/src/index.ts';
import {createSearchService} from '../../../../platform/search/src/index.ts';
import {createRunsService,createWorkScanner,noPublication,registerEngine,registerArtifact,registerRuntimeVersion,retireRuntimeVersion,executionIdentity,updateComputePool} from '../../../../platform/runs/src/index.ts';
import {createComputeProcessScanner} from '../../../../platform/runs/src/compute-host.ts';
import {adminContext,manifestFor,refOf,seedCatalogEngine,seedPythonEngine,seedDuckdbEngine} from '../../../../platform/runs/src/testing.ts';
import {createQueryResultPublisher,expandFunctionCalls} from '../../../../platform/queries/src/index.ts';
import {buildApp} from '../../../../platform/api/src/index.ts';
import {digest} from '../../../../platform/contracts-ts/src/index.ts';
import {createDispatcher} from '../../src/dispatcher.ts';
import {createDockerProxy} from '../../src/docker-proxy.ts';
import {createDockerClient} from '../../src/docker-client.ts';
import {dockerSandbox} from '../../src/sandbox.ts';
import {loadProfiles,libsDirsFromEnv} from '../../src/profiles.ts';
import {createComputeProcesses} from '../../src/compute-processes.ts';
import {createPipelinesService} from '../../../../platform/pipelines/src/index.ts';
import {identityOf} from '../../../../platform/runs/test/pg/world.ts';
import {unwrap} from '../../../../platform/catalog/src/index.ts';
import {Refusal} from '../../../../platform/contracts-ts/src/index.ts';
import {registerRowFilter} from '../../../../platform/catalog/src/index.ts';
import {PolarisSnapshotPublisher,StorageGateway,PageReader} from '../../../../platform/storage/src/index.ts';
import {runtimeStorage} from '../support/runtime-storage.ts';
import {runAdapter,pythonScan} from '../../src/python-adapter.ts';
import {createPageInputReader,createScanMaterializer} from '../../src/inputs.ts';
import type {SandboxInput} from '../../src/sandbox.ts';

const root=fileURLToPath(new URL('../../../../',import.meta.url)),tenant='udf-proof',ws='ws-1',policy={versionKey:randomBytes(32)},ctx=adminContext(tenant,ws);
const profiles=loadProfiles(root,{libsDirs:libsDirsFromEnv(process.env)});
let db:Awaited<ReturnType<typeof createTestDb>>,app:ReturnType<typeof db.openApp>,api:ReturnType<typeof buildApp>,idp:TestIdp,scanner:ReturnType<typeof createWorkScanner>,dispatcher:ReturnType<typeof createDispatcher>,proxy:ReturnType<typeof createDockerProxy>;
const events:unknown[]=[],unexpected:unknown[]=[];
let home:string;
let catalog:ReturnType<typeof createCatalogService>,runs:ReturnType<typeof createRunsService>;
let processScanner:ReturnType<typeof createComputeProcessScanner>,processes:ReturnType<typeof createComputeProcesses>;
let dockerClient:ReturnType<typeof createDockerClient>;
before(async()=>{
 db=await createTestDb();app=db.openApp(4);idp=await TestIdp.start();
 catalog=createCatalogService({cursorKey:randomBytes(32),policy});
 runs=createRunsService({policy,publisher:createQueryResultPublisher(noPublication,{catalog,policy})});
 await app.withTenant(tenant,async s=>{
  for(const subjectId of ['ana','bia'])await grantMembership(s,ctx,{workspaceId:ws,subjectId,subjectKind:'human',groups:['analysts']});
  await grantMembership(s,ctx,{workspaceId:ws,subjectId:'svc-dispatcher',subjectKind:'service',groups:[]});
  for(const engine of ['python-sandbox','duckdb','python-data','duckdb-data']) {
   await seedCatalogEngine(s,ctx,ws,engine,{maxConcurrentRuns:1,memoryBytes:256*1024**2});
  }
  // Like the installer's compact pools: no minimum process reserve idle capacity.
  await s.query('UPDATE fundacao.compute_pools SET min_processes=0 WHERE tenant_id=$1 AND workspace_id=$2',[tenant,ws]);
  for(const [kind,id,operations] of [['query',undefined,['create','read','write','execute']],['notebook',undefined,['create']],['engine',undefined,['read']],['compute_pool',undefined,['read','execute']],['catalog','workspace',['read']],['schema','workspace.default',['read','create_function']]] as const)
   await publishPolicy(s,ctx,{policyId:'proof-'+kind,workspaceId:ws,subject:{kind:'group',id:'analysts'},resource:{kind,...(id?{id}:{})},operations:[...operations]});
  await catalog.ensureDefaultNamespaces(s,ws,{principal:ctx.actor,requestId:'seed'});
  for(const subjectId of ['ana','bia']){const folders=await ensureWorkspaceHome(s,ws,{subjectId,email:subjectId+'@example.invalid'},{principal:ctx.actor,requestId:'seed'});if(subjectId==='ana')home=folders.homeId;}
 });
 api=buildApp({context:{readiness:[],db:app,runs,security:{identity:createIdentityService({config:idp.config()}),catalog,policy,search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:policy.versionKey})}},onError:e=>unexpected.push(e)});
 proxy=createDockerProxy({upstream:{socketPath:process.env.DATACUBE_DOCKER_SOCKET??(process.platform==='win32'?'//./pipe/docker_engine':'/var/run/docker.sock')},profiles});
 const client=dockerClient=createDockerClient(await proxy.listen({host:'127.0.0.1',port:0}));await client.ping();
 scanner=createWorkScanner({connectionString:db.systemUrl});
 processScanner=createComputeProcessScanner(db.systemUrl);
 processes=createComputeProcesses({db:app,scanner:processScanner,client,profiles,worker:'dc110-udf-proof',subject:'svc-dispatcher',maxMemoryBytes:512*1024**2,maxProcesses:2,onError:e=>events.push(e)});
 await processes.recover();await processes.tick();
 dispatcher=createDispatcher({db:app,runs,scanner,secrets:null,sandbox:dockerSandbox(client,processes.take),profiles,actor:{subjectId:'svc-dispatcher',workerId:'dc110-udf-proof'},readyPools:processes.readyPools,reserveClaim:processes.reserveClaim,releaseClaim:processes.releaseClaim,maxParallel:1,maxMemoryBytes:512*1024**2,log:e=>events.push(e),transformSource:(scope,spec,source)=>app.withTenant(tenant,async s=>{
  const i=await executionIdentity(s,spec.principal,{refreshPrincipal:true});assert.ok(i);
  return expandFunctionCalls(source,name=>catalog.functionForCall(s,i,name,{requestId:'dispatch'}),{subject:i.principal.subjectId,groups:i.principal.groups},{pythonUdfs:spec.runtime.id==='duckdb-python-3.12-data',pythonRuntime:'python-3.12-data@1'});
 },{subject:'svc-dispatcher'})});
});
test('Job fixes runtime while saving; Job/pipeline references prevent withdrawal before first run',async()=>{
 const adapter=JSON.parse(readFileSync(root+'/adapters/engines/duckdb-data/adapter.json','utf8'));
 for(const version of ['3','4'])await app.withTenant(tenant,async s=>{
  const meta={name:'duckdb',language:'sql',libraries:[],version},ref=refOf(tenant,ws,'runtime','duckdb',version);
  await registerArtifact(s,ctx,{manifest:manifestFor(ref,'runtime',adapter.engine.runtimeDigest)});
  await registerRuntimeVersion(s,ctx,{...meta,image:adapter.runtime.image,digest:adapter.engine.runtimeDigest,librariesDigest:digest(meta.libraries),engineId:'duckdb-data'});
 });
 const saved=await call('POST','/v1/queries:save',{queryId:'q-job-fixed',sql:'SELECT 7 AS n',dialect:'duckdb',parameters:null,datasets:[]},'job-query');assert.equal(saved.status,201,JSON.stringify(saved.body));
 const task={id:'q',kind:'query',query:saved.body.ref,parameters:{},budget:{cpuMillis:1000,memoryBytes:256*1024**2,timeoutSeconds:10,inputBytes:1024,outputBytes:1024,egressHosts:[],maxCalls:0}};
 const body={name:'Job fixo',schedule:null,tasks:[{...task,runtime:{name:'duckdb',version:'3'}}]};
 const created=await call('POST','/v1/jobs',body,'job-fixed');assert.equal(created.status,201,JSON.stringify(created.body));assert.deepEqual(created.body.tasks[0].runtime,body.tasks[0]!.runtime);
 const replay=await call('POST','/v1/jobs',body,'job-fixed');assert.equal(replay.body.ref.id,created.body.ref.id);
 const automatic=await call('POST','/v1/jobs',{name:'Job padrão fixado',schedule:null,tasks:[task]},'job-default-fixed');
 assert.equal(automatic.status,201,JSON.stringify(automatic.body));assert.deepEqual(automatic.body.tasks[0].runtime,{name:'duckdb',version:'1'});
 const dataRuntime={name:'duckdb-python-3.12-data',version:'1'};
 const dataJob=await call('POST','/v1/jobs',{name:'SQL no ambiente de dados',schedule:null,tasks:[{...task,runtime:dataRuntime}]},'job-data-runtime');
 assert.equal(dataJob.status,201,JSON.stringify(dataJob.body));assert.deepEqual(dataJob.body.tasks[0].runtime,dataRuntime);
 const wrongLanguage=await call('POST','/v1/jobs',{name:'Python não é motor SQL',schedule:null,tasks:[{...task,runtime:{name:'python-3.12-data',version:'1'}}]},'job-wrong-language');
 assert.equal(wrongLanguage.status,422,JSON.stringify(wrongLanguage.body));
 const updated=await call('PUT','/v1/jobs/'+created.body.ref.id,{name:'Job preservado',schedule:null,tasks:[task]},'job-preserved','ana',{'if-match':`"${created.body.revision}"`});
 assert.equal(updated.status,200,JSON.stringify(updated.body));assert.deepEqual(updated.body.tasks[0].runtime,{name:'duckdb',version:'3'});
 await app.withTenant(tenant,async s=>{
  const who=identityOf(tenant,'ana');
  await publishPolicy(s,ctx,{policyId:'proof-pipeline',workspaceId:ws,subject:{kind:'human',id:'ana'},resource:{kind:'pipeline'},operations:['create','read','write','publish','execute']});
  const asset=unwrap(await catalog.createAsset(s,who,{name:'Pipeline fixo',kind:'pipeline',parent:null,classification:'internal'},'pipe-fixed',{requestId:'proof'}));
  const pipelines=createPipelinesService({catalog,runs,policy});
  const result=await pipelines.createVersion(s,who,{pipelineId:asset.ref.id,runtime:refOf(tenant,ws,'runtime','duckdb','4'),steps:[{id:'s',kind:'sql',definition:saved.body.ref,dependsOn:[],inputs:[],outputSchema:{schemaVersion:'v1',columns:[{name:'n',type:'integer',nullable:false}]}}]},null,'pipe-runtime',{requestId:'proof'});
  assert.ok(result.ok,result.ok?'':JSON.stringify(result.refusal));
 });
 const refs=(await db.admin.query("SELECT DISTINCT definition_kind,runtime_version FROM fundacao.runtime_bindings WHERE runtime_name='duckdb' AND runtime_version IN ('3','4') ORDER BY runtime_version")).rows;
 assert.deepEqual(refs,[{definition_kind:'job',runtime_version:'3'},{definition_kind:'pipeline',runtime_version:'4'}]);
 assert.equal((await db.admin.query("SELECT 1 FROM fundacao.runs WHERE spec->'runtime'->>'version' IN ('3','4')")).rowCount,0);
 for(const version of ['3','4'])await assert.rejects(app.withTenant(tenant,s=>retireRuntimeVersion(s,ctx,{name:'duckdb',version})),(e:unknown)=>e instanceof Refusal&&e.status===409);
 const upgraded=await call('PUT','/v1/jobs/'+created.body.ref.id,{name:'Job atualizado',schedule:null,tasks:[{...task,runtime:{name:'duckdb',version:'4'}}]},'job-upgrade','ana',{'if-match':`"${updated.body.revision}"`});
 assert.equal(upgraded.status,200,JSON.stringify(upgraded.body));assert.deepEqual(upgraded.body.tasks[0].runtime,{name:'duckdb',version:'4'});
});
after(async()=>{await dispatcher?.idle();await processes?.close();await processScanner?.close();await scanner?.close();await proxy?.close();await api?.close();await idp?.stop();await db?.drop();assert.deepEqual(unexpected,[]);});
async function call(method:'GET'|'POST'|'PUT',url:string,body?:unknown,key='proof',who='ana',extra:Record<string,string>={}){
 const token=await idp.token({sub:who,tenant,scope:'datacube.read'});
 const r=await api.inject({method,url,headers:{authorization:'Bearer '+token,'idempotency-key':key,...(body===undefined?{}:{'content-type':'application/json'}),...extra},...(body===undefined?{}:{payload:JSON.stringify(body)})});
 return {status:r.statusCode,body:r.json()};
}
async function create(name:string,source:string,batch=false){
 const r=await call('PUT','/v1/functions/workspace/default/'+name,{language:'python',parameters:[{name:'v',type:'integer'}],returnType:'integer',body:source,runtime:'python-3.12-data@1',parameterStyle:batch?'pandas':'row',...(batch?{handler:'batch'}:{})},'fn-'+name);assert.equal(r.status,201,JSON.stringify(r.body));return r.body;
}
async function execute(name:string,sql:string,key='run-'+name,budget={}){
 const saved=await call('POST','/v1/queries:save',{queryId:'q-'+name,sql,dialect:'duckdb',parameters:null,datasets:[]},'save-'+name);assert.equal(saved.status,201,JSON.stringify(saved.body));
 const body={query:saved.body.ref,parameters:{},budget:{cpuMillis:10000,memoryBytes:256*1024**2,timeoutSeconds:20,inputBytes:1024*1024,outputBytes:65536,egressHosts:[],maxCalls:0,...budget}};
 const r=await call('POST','/v1/queries',body,key);assert.equal(r.status,202,JSON.stringify(r.body));
 const replay=await call('POST','/v1/queries',body,key);assert.equal(replay.body.ref.id,r.body.ref.id);
 await processes.tick();await dispatcher.tick();await dispatcher.idle();
 const row=(await db.admin.query('SELECT state,spec,receipt,failure FROM fundacao.runs WHERE run_id=$1',[r.body.ref.id])).rows[0];
 return {run:r.body,row,saved:saved.body,body};
}
test('SQL authenticated calls Python scalar and batch pandas; new runtime in existing pool DuckDB, replay and revocation',async()=>{
 await create('scalar','import numpy as np\nreturn int(np.add(v, 2))');
 const scalar=await execute('scalar','SELECT workspace.default.scalar(3) AS n');
 assert.equal(scalar.row.state,'succeeded',JSON.stringify([scalar.row.failure,events]));assert.equal(scalar.row.spec.runtime.id,'duckdb-python-3.12-data');assert.equal(scalar.row.spec.runtime.version,'1');
 const page=await call('GET','/v1/results/'+scalar.run.ref.id);assert.equal(page.status,200);assert.equal(page.body.rows[0][0].value,'5');
 await create('vector','import pandas as pd\ndef batch(values):\n for series in values:\n  yield series + 2',true);
 const vector=await execute('vector','SELECT workspace.default.vector(v) AS n FROM (VALUES (1),(2),(3)) AS x(v) ORDER BY n');
 assert.equal(vector.row.state,'succeeded',JSON.stringify([vector.row.failure,events]));
 assert.deepEqual((await call('GET','/v1/results/'+vector.run.ref.id)).body.rows.map((r:any[])=>r[0].value),['3','4','5']);
 await app.withTenant(tenant,s=>publishPolicy(s,ctx,{policyId:'bia-scalar',workspaceId:ws,subject:{kind:'human',id:'bia'},resource:{kind:'function',id:'workspace.default.scalar'},operations:['execute']}));
 const allowed=await call('POST','/v1/queries',scalar.body,'bia-allowed','bia');assert.equal(allowed.status,202,JSON.stringify(allowed.body));await processes.tick();await dispatcher.tick();await dispatcher.idle();
 await app.withTenant(tenant,s=>publishPolicy(s,ctx,{policyId:'bia-scalar',workspaceId:ws,subject:{kind:'human',id:'bia'},resource:{kind:'function',id:'workspace.default.scalar'},operations:['execute'],expiresAt:new Date(0)}));
 const revoked=await call('POST','/v1/queries',scalar.body,'bia-revoked','bia');assert.equal(revoked.status,403,JSON.stringify(revoked.body));
 const invalid=await call('PUT','/v1/functions/workspace/default/unapproved',{language:'python',parameters:[{name:'v',type:'integer'}],returnType:'integer',body:'return v',runtime:'python-3.12-data@99'},'invalid-dependency');assert.equal(invalid.status,422);
});
test('Python exception in query produces function_error, with message and without receipt',async()=>{
 await create('broken',"raise ValueError('dat110-exception')");
 const r=await execute('broken','SELECT workspace.default.broken(1) AS n');
 assert.equal(r.row.state,'failed',JSON.stringify([r.row,events]));
 assert.equal(r.row.failure.code,'function_error');assert.equal(r.row.failure.status,422);
 assert.equal(r.row.failure.errorClass,'function');assert.match(r.row.failure.message,/dat110-exception/);
 assert.equal(r.row.receipt,null);assert.equal((await call('GET','/v1/results/'+r.run.ref.id)).status,404);
});

test('UDF: Real memory and time fail without receipt of success or result',async()=>{
 await create('memory','blocks=[]\nwhile True: blocks.append(bytearray(8*1024*1024))');
 await create('timeout','import time\ntime.sleep(30)\nreturn v');
 for(const name of ['memory','timeout']){
  const r=await execute(name,`SELECT workspace.default.${name}(1) AS n`,'limits-'+name,{timeoutSeconds:name==='timeout'?2:20});
  assert.ok(['failed','expired'].includes(r.row.state),JSON.stringify([r.row,events]));assert.equal(r.row.receipt,null);assert.ok(r.row.failure);assert.equal((await call('GET','/v1/results/'+r.run.ref.id)).status,404);
  assert.equal(r.row.failure.code,name==='memory'?'quota_exceeded':'lease_expired');
 }
});
test('notebook records runtime in unchanging version; saving preserves and swap requires explicit selection',async()=>{
 const runtime={name:'python-3.12-data',version:'1'},cells=[{id:'a',kind:'code',language:'python',source:'1+1'}];
 const created=await call('POST','/v1/notebooks',{name:'Runtime fixo',parentId:home,language:'python',cells,runtime},'nb-runtime');
 assert.equal(created.status,201,JSON.stringify(created.body));assert.deepEqual(created.body.runtime,runtime);
 const url='/v1/notebooks/'+created.body.ref.id;
 const saved=await call('PUT',url,{cells},'nb-save','ana',{'if-match':`"${created.body.revision}"`});
 assert.equal(saved.status,200,JSON.stringify(saved.body));assert.deepEqual(saved.body.runtime,runtime);
 const old={name:'python-3.12',version:'1'};
 const changed=await call('PUT',url,{cells,runtime:old},'nb-change','ana',{'if-match':`"${saved.body.revision}"`});
 assert.equal(changed.status,200,JSON.stringify(changed.body));assert.deepEqual(changed.body.runtime,old);
 assert.deepEqual((await call('GET',url+'/versions/v1')).body.runtime,runtime);
 assert.equal((await call('GET',url,undefined,'nb-private','bia')).status,404);
 const bindings=(await db.admin.query('SELECT runtime_name,runtime_version FROM fundacao.runtime_bindings WHERE definition_id=$1 ORDER BY definition_version',[created.body.ref.id])).rows;
 assert.equal(bindings.length,3);assert.deepEqual(bindings.map(r=>[r.runtime_name,r.runtime_version]),[['python-3.12-data','1'],['python-3.12-data','1'],['python-3.12','1']]);
});

test('UDF with real Iceberg/S3 only gets authorized linhas/colunas; revocation prevents sandbox', {timeout:180_000},async()=>{
 const storage=await runtimeStorage(root);
 let realDispatcher:ReturnType<typeof createDispatcher>|undefined;
 try{
  const cursorKey=randomBytes(32),realCatalog=createCatalogService({cursorKey,policy,publisher:new PolarisSnapshotPublisher(storage)});
  const gateway=new StorageGateway(storage),reader=new PageReader({catalog:realCatalog,s3:storage.s3,cursorKey,windowBytes:128});
  const inputs=createPageInputReader({db:app,subject:'svc-dispatcher',reader,pageLimit:1,materialize:createScanMaterializer({catalog:realCatalog,gateway,scan:pythonScan(storage.adapter)})});
  const client=dockerClient;
  const sandbox=dockerSandbox(client,processes.take),seen:Record<string,SandboxInput>[]=[];
  realDispatcher=createDispatcher({db:app,runs,scanner,secrets:null,profiles,actor:{subjectId:'svc-dispatcher',workerId:'dc110-udf-proof'},inputs,readyPools:processes.readyPools,reserveClaim:processes.reserveClaim,releaseClaim:processes.releaseClaim,maxParallel:1,maxMemoryBytes:512*1024**2,log:e=>events.push(e),sandbox:async args=>{seen.push(args.job.inputs??{});return sandbox(args);},transformSource:(_scope,spec,source)=>app.withTenant(tenant,async s=>{
   const i=await executionIdentity(s,spec.principal,{refreshPrincipal:true});assert.ok(i);
   return expandFunctionCalls(source,name=>catalog.functionForCall(s,i,name,{requestId:'policy-dispatch'}),{subject:i.principal.subjectId,groups:i.principal.groups},{pythonUdfs:true,pythonRuntime:'python-3.12-data@1'});
  },{subject:'svc-dispatcher'})});
  const schema={schemaVersion:'v1',columns:[{name:'region',type:'string' as const,nullable:false},{name:'value',type:'integer' as const,nullable:false},{name:'secret',type:'string' as const,nullable:false}]};
  const writer=identityOf(tenant,'writer');
  const asset=await app.withTenant(tenant,async s=>{
   await publishPolicy(s,ctx,{policyId:'policy-writer',workspaceId:ws,subject:{kind:'human',id:'writer'},resource:{kind:'dataset'},operations:['create','read','write'],allowedColumns:['region','value','secret']});
   return unwrap(await realCatalog.createAsset(s,writer,{parent:null,kind:'dataset',name:'UDF real',classification:'internal'},'real-dataset',{requestId:'seed'}));
  });
  const staged=await runAdapter('stage',{dataset:{...asset.ref,version:'current'},runId:'policy-seed',attemptId:'a1',snapshotId:'policy-snapshot',expectedSnapshotId:null,schema,rows:[['BR',10,'private-10'],['BR',20,'private-20'],['AR',1000,'private-1000']].map(([region,value,secret])=>[{type:'string',value:region},{type:'integer',value:String(value)},{type:'string',value:secret}])},storage.adapter);
  assert.equal(staged.code,0,'physical stage of Iceberg');
  const metadataDigest=(JSON.parse(staged.stdout.toString()) as {metadataDigest:string}).metadataDigest;
  await app.withTenant(tenant,async s=>{
   unwrap(await realCatalog.commitSnapshot(s,writer,{commit:{dataset:{...asset.ref,version:'current'},expectedSnapshotId:null,newSnapshotId:'policy-snapshot',metadataDigest,runId:'policy-seed',attemptId:'a1',fencingToken:1,idempotencyKey:'policy-commit',validatedOutputDigest:digest(schema)},schema,format:'iceberg',physicalBinding:{tenantId:tenant,workspaceId:ws,kind:'iceberg-binding',id:'binding-'+asset.ref.id,version:'v1'}},{requestId:'seed'}));
   const filter=await registerRowFilter(s,ctx,{column:'region',operator:'in',values:[{type:'string',value:'BR'}]});
   await publishPolicy(s,ctx,{policyId:'policy-ana',workspaceId:ws,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:asset.ref.id},operations:['read'],allowedColumns:['region','value'],rowFilterDigest:filter.digest});
  });
  await create('policy_numpy','import numpy as np\nreturn int(np.add(v, 1))');
  const saved=await call('POST','/v1/queries:save',{queryId:'q-policy-real',sql:`SELECT sum(workspace.default.policy_numpy(value)) AS n FROM "${asset.ref.id}"`,dialect:'duckdb',parameters:null,datasets:[{...asset.ref,version:'current'}]},'save-policy');assert.equal(saved.status,201,JSON.stringify(saved.body));
  const body={query:saved.body.ref,parameters:{},budget:{cpuMillis:10000,memoryBytes:256*1024**2,timeoutSeconds:30,inputBytes:65536,outputBytes:65536,egressHosts:[],maxCalls:0}};
  const execute=async(key:string)=>{const r=await call('POST','/v1/queries',body,key);assert.equal(r.status,202,JSON.stringify(r.body));return r.body.ref.id as string;};
  const tick=async()=>{await processes.tick();await realDispatcher!.tick();await realDispatcher!.idle();};
  const state=async(id:string)=>(await db.admin.query('SELECT state,failure,receipt FROM fundacao.runs WHERE run_id=$1',[id])).rows[0];
  const run=await execute('policy-allowed');await tick();assert.equal((await state(run)).state,'succeeded',JSON.stringify([await state(run),events]));
  assert.deepEqual(seen.at(-1)![asset.ref.id]!.schema.columns.map(c=>c.name),['region','value']);assert.equal(seen.at(-1)![asset.ref.id]!.rows.length,2);
  for(const forbidden of ['secret','private-10','private-20','private-1000','AR','1000'])assert.ok(!JSON.stringify(seen.at(-1)).includes(forbidden));
  assert.equal((await call('GET','/v1/results/'+run)).body.rows[0][0].value,'32');
  const spy=await call('POST','/v1/queries:save',{queryId:'q-policy-spy',sql:`SELECT workspace.default.policy_numpy(length(secret)) AS n FROM "${asset.ref.id}"`,dialect:'duckdb',parameters:null,datasets:[{...asset.ref,version:'current'}]},'save-spy');assert.equal(spy.status,201,JSON.stringify(spy.body));
  const denied=await call('POST','/v1/queries',{...body,query:spy.body.ref},'policy-column-denied');assert.equal(denied.status,202,JSON.stringify(denied.body));await tick();
  const hidden=await state(denied.body.ref.id);assert.equal(hidden.state,'failed');assert.equal(hidden.failure.errorClass,'binder');assert.equal(hidden.receipt,null);assert.equal((await call('GET','/v1/results/'+denied.body.ref.id)).status,404);
  const revoked=await execute('policy-revoked'),before=seen.length;
  await app.withTenant(tenant,s=>publishPolicy(s,ctx,{policyId:'policy-ana',workspaceId:ws,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:asset.ref.id},operations:['read'],allowedColumns:['region','value'],expiresAt:new Date(0)}));
  await tick();const failed=await state(revoked);assert.equal(failed.state,'failed');assert.equal(failed.failure.code,'policy_revoked');assert.equal(failed.receipt,null);assert.equal(seen.length,before);assert.equal((await call('GET','/v1/results/'+revoked)).status,404);
 }finally{await realDispatcher?.idle();await storage.close();}
});
