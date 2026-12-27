// PG, real canon and DuckDB services on the sandbox. No other API/dispatcher of product rises.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {digest,Refusal} from '@datacube/contracts-ts';
import {publishPolicy,operationsFor,hostedAppCatalogResourcePolicyId,hostedAppResourcePolicyId} from '@datacube/policy';
import {grantMembership,revokeMembership} from '@datacube/identity';
import {adminContext,seedDuckdbEngine} from '@datacube/runs/testing';
import {getArtifactByDigest,registerComputePool} from '@datacube/runs';
import {createDockerProxy} from '../../../../workers/dispatcher/src/docker-proxy.ts';
import {createDockerClient} from '../../../../workers/dispatcher/src/docker-client.ts';
import {dockerSandbox} from '../../../../workers/dispatcher/src/sandbox.ts';
import {loadProfiles,libsDirsFromEnv} from '../../../../workers/dispatcher/src/profiles.ts';
import {A,B,WS,buildWorld,identityOf,worker} from '../../../queries/test/pg/world.ts';
import {hostedAppsFor} from '../../../api/src/hosted-apps/service.ts';
import {createHostedAppResources} from '../../src/hosted-resources.ts';
import {createSecretScopesService,Denied,lockWorkspace} from '@datacube/catalog';
import {createSecrets,keyEntryOf,workspaceSecretVault} from '@datacube/secrets';
import {HostedSecretEnvironmentInvalid,type HostedResourceTarget} from '../../src/hosted-resources.ts';

test('Secret Apps: canonical scope, private bootstrap, rotation and revocation',async t=>{
 const w=await buildWorld(),owner=identityOf(A,'ana'),bob=identityOf(A,'bob'),ctx=adminContext(A,WS);
 const cofre=createSecrets({keyring:{current:keyEntryOf(randomBytes(32)),previous:[]}}),vault=workspaceSecretVault(cofre);
 const policy={versionKey:w.policyKey},scopes=createSecretScopesService({policy,vault});
 let opens=0;
 const domain=createHostedAppResources({db:w.app,systemUrl:w.runs.testDb.systemUrl,runs:w.runs.runs,queries:w.queries,catalog:w.catalog,secretAccess:{scopes,vault:{...vault,async openForApp(...args){opens++;return vault.openForApp(...args);}}}});
 t.after(async()=>{await domain.close();await w.close();});
 const info={runtimes:[{id:'node',runtime:'node' as const,packages:{}}],memoryBytes:268435456,nanoCpus:1e9,maxRunning:1,running:0,resources:true,secretResources:true};
 const request={requestId:'secret-runtime'},name='secret-runtime',alias='secret';
 const plaintext='private-fixture-λ-'+randomBytes(16).toString('hex');
 const makeScope=(i:typeof owner,n:string)=>w.app.withTenant(A,s=>scopes.create(s,i,{name:n},n,request));
 const put=(i:typeof owner,scopeId:string,key:string,value:string,rev:number)=>w.app.withTenant(A,s=>scopes.putKey(s,i,scopeId,key,{value},`"${rev}"`,`put-${key}-${rev}`,request));
 await w.app.withTenant(A,s=>grantMembership(s,ctx,{workspaceId:WS,subjectId:'bob',subjectKind:'human'}));
 const first=await makeScope(owner,'app-scope'),other=await makeScope(bob,'foreign-scope');
 const {key}=await put(owner,first.id,'token',plaintext,1),foreign=(await put(bob,other.id,'token',plaintext,1)).key;
 const binding={alias,kind:'secret' as const,scopeId:first.id,keyId:key.id,permission:'read' as const};
 const app=await w.app.withTenant(A,async s=>{
  await publishPolicy(s,ctx,{policyId:'create-secret-app',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'hosted_app',id:WS},operations:['create']});
  await publishPolicy(s,ctx,{policyId:'read-other-scope',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'secret_scope',id:other.id},operations:['read']});
  return hostedAppsFor({session:s,identity:owner,security:{policy}},request.requestId,info).create({name},'create-secret-app');
 });
 const withApp=<T>(run:(service:ReturnType<typeof hostedAppsFor>)=>Promise<T>,cap=true)=>w.app.withTenant(A,s=>run(hostedAppsFor({session:s,identity:owner,security:{policy}},request.requestId,{...info,secretResources:cap})));
 const bind=(item:typeof binding,idem:string,cap=true)=>withApp(service=>service.replaceResources(name,{items:[item]},app.revision,idem),cap);
 const refused=(status:number)=>(error:unknown)=>error instanceof Refusal&&error.status===status;
 await assert.rejects(bind(binding,'capability-disabled',false),refused(503));
 await assert.rejects(bind({...binding,keyId:foreign.id},'key-mismatch'),refused(404));
 await assert.rejects(bind({...binding,scopeId:other.id,keyId:foreign.id},'no-grant-authority'),refused(403));
 const bound=await bind(binding,'bound-secret');assert.deepEqual(bound.items,[binding]);
 const deployed=await withApp(service=>service.command(name,'deploy',bound.revision,'deploy-secret',{files:[
  {path:'app.js',content:Buffer.from('console.log("app")').toString('base64')},
  {path:'app.yaml',content:Buffer.from('command: [node, app.js]\nenv:\n  - name: APP_KEY\n    valueFrom: secret\n').toString('base64')},
 ]}));
 const target={tenant:A,workspace:WS,app:app.id,deployment:deployed.pendingDeployment!.id,generation:deployed.revision};
 assert.equal(await domain.validate(target),true);assert.equal(opens,0);
 assert.deepEqual({...((await domain.environment(target,{})).secrets)},{});assert.equal(opens,0);
 for(const wrong of [{...target,tenant:B},{...target,workspace:'foreign'},{...target,app:randomUUID()},{...target,generation:0},{...target,deployment:randomUUID()}]){
  assert.equal(await domain.validate(wrong),false);
  await assert.rejects(domain.environment(wrong,{APP_KEY:alias}));
 }
 assert.equal(opens,0);
 const delivered=await domain.environment(target,{APP_KEY:alias,ANOTHER_KEY:alias});
 try{
  assert.deepEqual({...delivered.values},{});assert.equal(delivered.secrets.APP_KEY!.toString('utf8'),plaintext);
  assert.equal(delivered.secrets.APP_KEY,delivered.secrets.ANOTHER_KEY);assert.equal(opens,1);
  assert.deepEqual(delivered.secretVersions,[{alias,id:key.id,revision:'1'}]);
 }finally{for(const value of Object.values(delivered.secrets))value.fill(0);}
 const captured=delivered.secretVersions;
 await put(owner,first.id,'unrelated','a',2);
 assert.equal(await domain.validate(target,captured),true,'other key does not invalidate the revision delivered');
 await put(owner,first.id,'token','rotated',3);
 assert.equal(await domain.validate(target,captured),false);
 assert.equal(await domain.validate(target),true);
 await put(owner,first.id,'token','λ'.repeat(4097),4);
 await assert.rejects(domain.environment(target,{APP_KEY:alias}),HostedSecretEnvironmentInvalid);
 const metadata=await w.app.withTenant(A,async s=>({
  deployments:(await s.query('SELECT env,env_refs,files FROM aplicacoes.hosted_app_deployments WHERE app_id=$1',[app.id])).rows,
  access:(await s.query('SELECT operations,purpose FROM fundacao.effective_policies WHERE subject_id=$1 AND resource_kind=$2 AND resource_id=$3',[app.servicePrincipal.id,'secret_scope',first.id])).rows,
  audit:(await s.query('SELECT operation,payload_digest FROM fundacao.audit WHERE subject_id=$1',[app.servicePrincipal.id])).rows,
 }));
 assert.deepEqual(metadata.deployments[0]!.env,{});assert.deepEqual(metadata.deployments[0]!.env_refs,{APP_KEY:alias});
 assert.deepEqual(metadata.access,[{operations:['read'],purpose:null}]);assert.ok(!JSON.stringify(metadata).includes(plaintext));
 const serviceSubject={kind:'service' as const,id:app.servicePrincipal.id};
 const managed={policyId:hostedAppCatalogResourcePolicyId(WS,app.id,alias,'secret_scope',first.id,'view'),workspaceId:WS,subject:serviceSubject,resource:{kind:'secret_scope',id:first.id},operations:['read']};
 await w.app.withTenant(A,s=>publishPolicy(s,ctx,{...managed,purpose:'interactive'}));
 assert.equal(await domain.validate(target),false);
 await w.app.withTenant(A,s=>publishPolicy(s,ctx,{...managed,expiresAt:new Date(0)}));
 assert.equal(await domain.validate(target),false);
 await assert.rejects(domain.environment(target,{APP_KEY:alias}));
 await w.app.withTenant(A,s=>publishPolicy(s,ctx,{...managed,policyId:'manual-secret-grant',purpose:'service'}));
 assert.equal(await domain.validate(target),true);
 await w.app.withTenant(A,s=>scopes.removeKey(s,owner,first.id,'token','"5"','remove-secret',request));
 assert.notEqual((await put(owner,first.id,'token','recreated',6)).key.id,key.id);
 assert.equal(await domain.validate(target),false);
 await withApp(service=>service.replaceResources(name,{items:[]},deployed.revision,'remove-secret-binding'),false);
 const manual=await w.app.withTenant(A,s=>s.query("SELECT 1 FROM fundacao.effective_policies WHERE policy_id='manual-secret-grant' AND expires_at IS NULL"));
 assert.equal(manual.rows.length,1);
});

test('SQL Apps: SP/associa admission, authorized commit, revocation and durable recovery',async t=>{
 const w=await buildWorld();let gateOpen=true;
 const domain=createHostedAppResources({db:w.app,systemUrl:w.runs.testDb.systemUrl,runs:w.runs.runs,queries:w.queries,catalog:w.catalog,gate:{check:async()=>({open:gateOpen})}});
 t.after(async()=>{gateOpen=true;await domain.close();await w.close();});
 const owner=identityOf(A,'ana'),ctx=adminContext(A,WS),alias='sql-warehouse';
 const info={runtimes:[{id:'node',runtime:'node' as const,packages:{}}],memoryBytes:268435456,nanoCpus:1e9,maxRunning:1,running:0,resources:true};
 const scope=(session:any)=>({session,identity:owner,security:{policy:{versionKey:w.policyKey}}});
 const app=await w.app.withTenant(A,async s=>{
  await publishPolicy(s,ctx,{policyId:'create-hosted',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'hosted_app',id:WS},operations:['create']});
  await publishPolicy(s,ctx,{policyId:'manage-warehouse',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'compute_pool',id:w.duck[A]!.poolId},operations:operationsFor('compute_pool','manage')});
  const service=hostedAppsFor(scope(s),'setup',info);
  const created=await service.create({name:'resource-runtime',template:'hello-world-nodejs'},'setup');
  await service.replaceResources(created.name,{items:[{alias,kind:'sql_warehouse',poolId:w.duck[A]!.poolId,permission:'use'}]},created.revision,'bind');return created;
 });
 const target:HostedResourceTarget={tenant:A,workspace:WS,app:app.id,deployment:app.pendingDeployment!.id,generation:3};
 const rows=()=>w.app.withTenant(A,s=>s.query('SELECT * FROM aplicacoes.hosted_app_resource_runs WHERE app_id=$1',[app.id]));
 async function start(sql='SELECT 7 AS answer'){
  const abort=new AbortController();let settled:any;
  const promise=domain.query(target,{operation:'sql.query',resource:alias,sql},abort.signal).then(value=>settled={ok:true as const,value},error=>settled={ok:false as const,error});
  for(let n=0;n<80;n++){const found=(await rows()).rows[0];if(found)return {abort,promise,row:found};if(settled)throw settled.error??Error('missing association');await delay(25);}
  abort.abort();await promise;throw Error('association timeout');
 }
 await t.test('solves current environment and executes private artifact in real DuckDB without creating wide',async st=>{
  assert.equal(await domain.validate(target),true);
  for(const foreign of [{...target,tenant:B},{...target,workspace:'foreign'},{...target,app:randomUUID()},{...target,generation:0},{...target,deployment:randomUUID()}])assert.equal(await domain.validate(foreign),false);
  assert.equal(await domain.authorize(target,alias,new AbortController().signal),true);
  assert.equal(await domain.authorize({...target,tenant:B},alias,new AbortController().signal),false);
  assert.equal(await domain.authorize({...target,app:randomUUID()},alias,new AbortController().signal),false);
  assert.deepEqual({...(await domain.environment(target,{WAREHOUSE_ID:alias})).values},{WAREHOUSE_ID:w.duck[A]!.poolId});
  const job=await start();assert.equal(job.row.subject_id,app.servicePrincipal.id);
  assert.equal((await w.app.withTenant(B,s=>s.query('SELECT * FROM aplicacoes.hosted_app_resource_runs'))).rows.length,0);
  const mismatch=await w.app.withTenant(A,s=>w.runs.runs.cancelBound(s,WS,job.row.run_id,{subjectId:job.row.subject_id,specDigest:'sha256:'+'0'.repeat(64),poolId:job.row.pool_id},{requestId:'wrong-bound'}));assert.equal(mismatch,null);
  const claim=(await w.runs.claim(A,worker))!;assert.equal(claim.run.ref.id,job.row.run_id);assert.equal(claim.spec.principal.subjectId,app.servicePrincipal.id);
  await w.app.withTenant(A,s=>w.runs.runs.heartbeat(s,worker,WS,job.row.run_id,claim.attempt.lease));
  const root=fileURLToPath(new URL('../../../../',import.meta.url));
  const profile=loadProfiles(root,libsDirsFromEnv(process.env)).find(p=>p.engineId==='duckdb');assert.ok(profile,'DuckDB profile prepared with verified libraries');
  const proxy=createDockerProxy({upstream:{socketPath:process.platform==='win32'?'//./pipe/docker_engine':'/var/run/docker.sock'},profiles:[profile]});
  st.after(()=>proxy.close());
  const client=createDockerClient(await proxy.listen({host:'127.0.0.1',port:0}));
  const artifact=await w.app.withTenant(A,s=>getArtifactByDigest(s,WS,claim.spec.definitionDigest));assert.ok(artifact?.content);
  const executed=await dockerSandbox(client)({profile,attempt:claim.attempt.id,worker:'app-sql-proof',memoryBytes:256*1024**2,timeoutMs:15000,cpuSeconds:10,outputBytes:65536,job:{source:JSON.parse(artifact.content).sql,entrypoint:'query',parameters:{},secrets:{},inputs:{} as never}});
  assert.equal(executed.outcome,'ok',JSON.stringify(executed));
  const attachment=executed.value;const hash=digest(attachment);assert.equal(executed.resultDigest,hash);
  const committed=await w.app.withTenant(A,s=>w.runs.runs.commit(s,worker,WS,job.row.run_id,{dataset:{tenantId:A,workspaceId:WS,kind:'run',id:job.row.run_id,version:'1'},expectedSnapshotId:null,newSnapshotId:claim.attempt.id,metadataDigest:hash,runId:job.row.run_id,attemptId:claim.attempt.id,fencingToken:claim.attempt.lease.fencingToken,idempotencyKey:'commit-resource',validatedOutputDigest:hash},{key:'commit-resource',requestId:'commit-resource',attachment}));assert.equal(committed.run.state,'succeeded');
  const outcome=await job.promise;assert.ok(outcome.ok);assert.deepEqual(outcome.value.rows,[['7']]);assert.equal((await rows()).rows.length,0);
  assert.equal(await domain.authorize(target,alias,job.abort.signal),true);
  assert.equal(await domain.authorize({...target,app:randomUUID()},alias,job.abort.signal),false);
  await w.app.withTenant(A,s=>publishPolicy(s,ctx,{policyId:'other-query-reader',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'query'},operations:['read']}));
  const hidden=await w.app.withTenant(A,s=>w.queries.get(s,identityOf(A,'bob'),job.row.definition.id,job.row.definition.version,{requestId:'other-reader'}));assert.ok(hidden instanceof Denied);
  const broad=(await w.app.withTenant(A,s=>s.query("SELECT operations FROM fundacao.effective_policies WHERE subject_id=$1 AND resource_kind='query'",[app.servicePrincipal.id]))).rows;assert.ok(broad.length>0);assert.ok(broad.every(r=>!r.operations.includes('create')&&!r.operations.includes('write')));
 });
 await t.test('revalida idle warehouse and purpose of grants without SQL or valueFrom',async()=>{
  const poolId='idle-resource-pool',seeded=w.duck[A]!;
  const made=await w.app.withTenant(A,async s=>{
   await registerComputePool(s,ctx,WS,{poolId,engineId:seeded.engineId,state:'ready',maxConcurrentRuns:1,maxQueuedRuns:5,budget:seeded.pool.pool.budget});
   await publishPolicy(s,ctx,{policyId:'manage-idle-pool',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'compute_pool',id:poolId},operations:operationsFor('compute_pool','manage')});
   return hostedAppsFor(scope(s),'idle-app',info).create({name:'idle-resources',template:'hello-world-nodejs',resources:[
    {alias,kind:'sql_warehouse',poolId:seeded.poolId,permission:'use'},
    {alias:'idle',kind:'sql_warehouse',poolId,permission:'use'},
   ]},'idle-app');
  });
  const idle={tenant:A,workspace:WS,app:made.id,deployment:made.pendingDeployment!.id,generation:3};
  const rule={policyId:hostedAppResourcePolicyId(WS,made.id,'idle',poolId),workspaceId:WS,subject:{kind:'service' as const,id:made.servicePrincipal.id},resource:{kind:'compute_pool',id:poolId},operations:operationsFor('compute_pool','use')};
  assert.equal(await domain.validate(idle),true);
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT 1 FROM aplicacoes.hosted_app_resource_runs WHERE app_id=$1',[made.id]))).rows.length,0);
  await w.app.withTenant(A,s=>publishPolicy(s,ctx,{...rule,expiresAt:new Date(0)}));
  assert.equal(await domain.validate(idle),false);
  await w.app.withTenant(A,s=>publishPolicy(s,ctx,{...rule,purpose:'interactive'}));
  assert.equal(await domain.validate(idle),false);
  await w.app.withTenant(A,s=>publishPolicy(s,ctx,{...rule,purpose:'service'}));
  assert.equal(await domain.validate(idle),true);
 });
 await t.test('source revoked after calculation refuses final delivery authorisation',async()=>{
  const source=await w.dataset(A,'resource-source',{schemaVersion:'1',columns:[{name:'answer',type:'integer',nullable:false}]});
  const sourceRule='hosted-source-reader';
  await w.app.withTenant(A,async s=>{
   await w.catalog.ensureDefaultNamespaces(s,WS,{principal:ctx.actor,requestId:'source-namespace'});
   await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'resource_source',datasetId:source.id,createdBy:'admin',now:w.clock.current});
   await publishPolicy(s,ctx,{policyId:'resource-use-catalog',workspaceId:WS,subject:{kind:'service',id:app.servicePrincipal.id},resource:{kind:'catalog'},operations:['use_catalog','use_schema']});
   await publishPolicy(s,ctx,{policyId:'resource-use-schema',workspaceId:WS,subject:{kind:'service',id:app.servicePrincipal.id},resource:{kind:'schema'},operations:['use_schema']});
   await publishPolicy(s,ctx,{policyId:sourceRule,workspaceId:WS,subject:{kind:'service',id:app.servicePrincipal.id},resource:{kind:'dataset',id:source.id},operations:['read'],allowedColumns:['answer']});
  });
  const job=await start('SELECT answer FROM workspace.default.resource_source');const claim=(await w.runs.claim(A,worker))!;
  await w.app.withTenant(A,s=>w.runs.runs.heartbeat(s,worker,WS,job.row.run_id,claim.attempt.lease));
  // This case isolates source authorization: payload fixture, not physical storage execution.
  // SELECT 7 above is the physical proof of the engine of this round.
  const attachment={columns:[{name:'answer',type:'integer',nullable:false}],rows:[['11']]},hash=digest(attachment);
  await w.app.withTenant(A,s=>w.runs.runs.commit(s,worker,WS,job.row.run_id,{dataset:{tenantId:A,workspaceId:WS,kind:'run',id:job.row.run_id,version:'1'},expectedSnapshotId:null,newSnapshotId:claim.attempt.id,metadataDigest:hash,runId:job.row.run_id,attemptId:claim.attempt.id,fencingToken:claim.attempt.lease.fencingToken,idempotencyKey:'source-commit',validatedOutputDigest:hash},{key:'source-commit',requestId:'source-commit',attachment}));
  const calculated=await job.promise;assert.ok(calculated.ok);assert.deepEqual(calculated.value.rows,[['11']]);
  assert.equal(await domain.authorize(target,alias,job.abort.signal),true);
  await w.app.withTenant(A,s=>publishPolicy(s,ctx,{policyId:sourceRule,workspaceId:WS,subject:{kind:'service',id:app.servicePrincipal.id},resource:{kind:'dataset',id:source.id},operations:['read'],allowedColumns:['answer'],expiresAt:new Date(0)}));
  assert.equal(await domain.authorize(target,alias,new AbortController().signal),true);
  assert.equal(await domain.authorize(target,alias,job.abort.signal),false);
 });
 await t.test('durable limit of eight calls keeps slots up to SQL cancellation',async()=>{
  const aborts=Array.from({length:8},()=>new AbortController());
  const jobs=aborts.map(abort=>domain.query(target,{operation:'sql.query',resource:alias,sql:'SELECT 1 AS answer'},abort.signal).then(()=>true,()=>false));
  for(let n=0;(await rows()).rows.length<8&&n<160;n++)await delay(25);
  assert.equal((await rows()).rows.length,8);
  await assert.rejects(()=>domain.query(target,{operation:'sql.query',resource:alias,sql:'SELECT 2'},new AbortController().signal));
  assert.equal((await rows()).rows.length,8);aborts.forEach(a=>a.abort());await Promise.all(jobs);assert.equal((await rows()).rows.length,0);
 });
 await t.test('abort and repeal of SP cancel run, not only answer',async()=>{
  const aborted=await start();const claimed=(await w.runs.claim(A,worker))!;
  await w.app.withTenant(A,s=>w.runs.runs.heartbeat(s,worker,WS,aborted.row.run_id,claimed.attempt.lease));
  let settled=false;void aborted.promise.then(()=>{settled=true;});aborted.abort.abort();
  for(let n=0;n<80;n++){const current=await w.app.withTenant(A,s=>s.query('SELECT state FROM fundacao.runs WHERE run_id=$1',[aborted.row.run_id]));if(current.rows[0]!.state==='cancel_requested')break;await delay(25);}
  assert.equal(settled,false);assert.equal((await rows()).rows.length,1);
  const stopped=await w.app.withTenant(A,s=>w.runs.runs.finish(s,worker,WS,aborted.row.run_id,{attemptId:claimed.attempt.id,fencingToken:claimed.attempt.lease.fencingToken,outcome:'canceled'},{requestId:'resource-stopped'}));assert.equal(stopped.state,'canceled');
  assert.equal((await aborted.promise).ok,false);
  let state=await w.app.withTenant(A,s=>s.query('SELECT state FROM fundacao.runs WHERE run_id=$1',[aborted.row.run_id]));assert.equal(state.rows[0]!.state,'canceled');
  const revoked=await start();await w.app.withTenant(A,s=>revokeMembership(s,ctx,{workspaceId:WS,subjectId:app.servicePrincipal.id}));assert.equal((await revoked.promise).ok,false);
  state=await w.app.withTenant(A,s=>s.query('SELECT state FROM fundacao.runs WHERE run_id=$1',[revoked.row.run_id]));assert.equal(state.rows[0]!.state,'canceled');
  await assert.rejects(()=>domain.environment(target,{ID:alias}));
  assert.equal(await domain.validate(target),false);
  await w.app.withTenant(A,s=>grantMembership(s,ctx,{workspaceId:WS,subjectId:app.servicePrincipal.id,subjectKind:'service'}));
  assert.equal(await domain.validate(target),true);
 });
 await t.test('removal and recreation of the aliases do not resurrect old SQL with SP still active',async()=>{
  const job=await start();
  await w.app.withTenant(A,s=>hostedAppsFor(scope(s),'unbind',info).replaceResources(app.name,{items:[]},3,'unbind'));
  assert.equal((await job.promise).ok,false);
  const state=await w.app.withTenant(A,s=>s.query('SELECT state FROM fundacao.runs WHERE run_id=$1',[job.row.run_id]));assert.equal(state.rows[0]!.state,'canceled');
  await w.app.withTenant(A,s=>hostedAppsFor(scope(s),'rebind',info).replaceResources(app.name,{items:[{alias,kind:'sql_warehouse',poolId:w.duck[A]!.poolId,permission:'use'}]},4,'rebind'));
  assert.equal(await domain.authorize(target,alias,new AbortController().signal),false);target.generation=5;
  assert.equal(await domain.validate({...target,generation:3}),false);
  assert.equal(await domain.validate(target),true);
  assert.equal(await domain.authorize(target,alias,new AbortController().signal),true);
 });
 await t.test('another coordinator recovers orphaned work even with valid App/SP/vincle',async()=>{
  const job=await start();
  const recovered=createHostedAppResources({db:w.app,systemUrl:w.runs.testDb.systemUrl,runs:w.runs.runs,queries:w.queries,catalog:w.catalog});
  try{
   await recovered.reconcile();assert.equal((await rows()).rows.length,1);
  }finally{await recovered.close();}
  assert.equal((await rows()).rows.length,1);
  gateOpen=false;await job.promise;assert.equal((await rows()).rows.length,1);gateOpen=true;
  const replacement=createHostedAppResources({db:w.app,systemUrl:w.runs.testDb.systemUrl,runs:w.runs.runs,queries:w.queries,catalog:w.catalog});
  try{
   await w.app.withTenant(A,s=>s.query("UPDATE aplicacoes.hosted_app_resource_runs SET heartbeat_at=clock_timestamp()-interval '11 seconds' WHERE request_id=$1",[job.row.request_id]));
   await replacement.reconcile();assert.equal((await rows()).rows.length,0);
  }finally{await replacement.close();}
  const state=await w.app.withTenant(A,s=>s.query('SELECT state FROM fundacao.runs WHERE run_id=$1',[job.row.run_id]));assert.equal(state.rows[0]!.state,'canceled');
 });
 await t.test('association survives the gate closed and Delete, and reconciliation cleans the orphaned run',async()=>{
  const job=await start();gateOpen=false;assert.equal((await job.promise).ok,false);assert.equal((await rows()).rows.length,1);
  await w.app.withTenant(A,s=>hostedAppsFor(scope(s),'delete',info).remove(app.name,5));assert.equal((await rows()).rows.length,1);
  gateOpen=true;await domain.reconcile();assert.equal((await rows()).rows.length,0);
  const state=await w.app.withTenant(A,s=>s.query('SELECT state FROM fundacao.runs WHERE run_id=$1',[job.row.run_id]));assert.equal(state.rows[0]!.state,'canceled');
 });
 await t.test('UC valueFrom and SQL revalidate USE and the captured generation, up to without envRefs',async()=>{
  const schema={schemaVersion:'1',columns:[{name:'answer',type:'integer' as const,nullable:false}]},name={catalog:'workspace',schema:'default',table:'runtime_uc'};
  const source=await w.dataset(A,'runtime-uc',schema);
  await w.app.withTenant(A,async s=>{
   await w.catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,requestId:'runtime-uc'});
   await w.catalog.registerTable(s,WS,{...name,datasetId:source.id,createdBy:'ana',now:new Date()});
   for(const [kind,id]of [['dataset',source.id],['catalog','workspace'],['schema','workspace.default']] as const)await publishPolicy(s,ctx,{policyId:'uc-manager-'+kind,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind,id},operations:operationsFor(kind,'manage'),allowedColumns:['answer']});
  });
  const made=await w.app.withTenant(A,s=>hostedAppsFor(scope(s),'uc-app',info).create({name:'uc-runtime',template:'hello-world-nodejs',resources:[{alias,kind:'sql_warehouse',poolId:w.duck[A]!.poolId,permission:'use'},{alias:'table',kind:'uc_table',datasetId:source.id,permission:'select'}]},'uc-app'));
  const uc={tenant:A,workspace:WS,app:made.id,deployment:made.pendingDeployment!.id,generation:3};
  assert.equal(await domain.validate(uc),true);
  assert.deepEqual({...(await domain.environment(uc,{TABLE_NAME:'table'})).values},{TABLE_NAME:'workspace.default.runtime_uc'});
  assert.equal(await domain.authorize(uc,alias,new AbortController().signal),true);
  let treeReady!:()=>void,releaseTree!:()=>void;
  const treeHeld=new Promise<void>(resolve=>{treeReady=resolve;}),treeRelease=new Promise<void>(resolve=>{releaseTree=resolve;});
  const treeHolder=w.app.withTenant(A,async s=>{await lockWorkspace(s,WS);treeReady();await treeRelease;});
  await treeHeld;
  const alongsideWorkspace=domain.authorize(uc,alias,new AbortController().signal);
  try{assert.equal(await Promise.race([alongsideWorkspace,delay(2000).then(()=>null)]),true,'the file tree does not block Hosted Apps features');}
  finally{releaseTree();await treeHolder;await alongsideWorkspace;}
  // Force the order that caused cycle: warehouse awaits capacity, UC enters then.
  const otherWorkspace='apps-other-ws',otherOwner={...owner,principal:{...owner.principal,workspaceId:otherWorkspace}},otherCtx=adminContext(A,otherWorkspace);
  const warehouse=await w.app.withTenant(A,async s=>{
   await grantMembership(s,ctx,{workspaceId:otherWorkspace,subjectId:'ana',subjectKind:'human',groups:['analysts']});
   const pool=await seedDuckdbEngine(s,otherCtx,otherWorkspace,{usersCanUse:false});
   await publishPolicy(s,otherCtx,{policyId:'other-app-create',workspaceId:otherWorkspace,subject:{kind:'human',id:'ana'},resource:{kind:'hosted_app',id:otherWorkspace},operations:['create']});
   await publishPolicy(s,otherCtx,{policyId:'other-pool-manage',workspaceId:otherWorkspace,subject:{kind:'human',id:'ana'},resource:{kind:'compute_pool',id:pool.poolId},operations:operationsFor('compute_pool','manage')});
   return hostedAppsFor({session:s,identity:otherOwner,security:{policy:{versionKey:w.policyKey}}},'other-app',info).create({name:'warehouse-other-ws',template:'hello-world-nodejs',resources:[{alias,kind:'sql_warehouse',poolId:pool.poolId,permission:'use'}]},'other-app');
  });
  let capacityReady!:()=>void,releaseCapacity!:()=>void;
  const held=new Promise<void>(resolve=>{capacityReady=resolve;}),release=new Promise<void>(resolve=>{releaseCapacity=resolve;});
  const holder=w.app.withTenant(A,async s=>{await s.query("SELECT pg_advisory_xact_lock(hashtextextended('hosted-resource-capacity',0))");capacityReady();await release;});
  await held;
  const otherTarget={tenant:A,workspace:otherWorkspace,app:warehouse.id,deployment:warehouse.pendingDeployment!.id,generation:3};
  const otherAbort=new AbortController(),ucAbort=new AbortController();
  const otherQuery=domain.query(otherTarget,{operation:'sql.query',resource:alias,sql:'SELECT 1'},otherAbort.signal).catch(error=>error);
  let ucQuery:Promise<unknown>|undefined;
  try{
   let waiting=false;for(let n=0;n<80;n++){waiting=(await w.runs.testDb.admin.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%hosted-resource-capacity%') AS waiting")).rows[0].waiting;if(waiting)break;await delay(25);}
   assert.equal(waiting,true,'first admission reached the capacity');
   ucQuery=domain.query(uc,{operation:'sql.query',resource:alias,sql:'SELECT 1'},ucAbort.signal).catch(error=>error);
   let blocked=0;for(let n=0;n<80;n++){blocked=(await w.runs.testDb.admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'")).rows[0].n;if(blocked>=2)break;await delay(25);}
   assert.ok(blocked>=2,'the two admissions are competing before releasing capacity.');releaseCapacity();await holder;
   let admitted=0;for(let n=0;n<80;n++){admitted=(await w.app.withTenant(A,s=>s.query<{n:number}>('SELECT count(*)::int AS n FROM aplicacoes.hosted_app_resource_runs WHERE app_id=ANY($1::uuid[])',[[warehouse.id,made.id]]))).rows[0]!.n;if(admitted===2)break;await delay(25);}
   assert.equal(admitted,2,'UC and warehouse of different workspaces admit without lock cycle');
  }finally{releaseCapacity();await holder;otherAbort.abort();ucAbort.abort();await otherQuery;if(ucQuery)await ucQuery;}
  const grant=hostedAppCatalogResourcePolicyId(WS,made.id,'table','catalog','workspace','USE CATALOG');
  await w.app.withTenant(A,s=>publishPolicy(s,ctx,{policyId:grant,workspaceId:WS,subject:{kind:'service',id:made.servicePrincipal.id},resource:{kind:'catalog',id:'workspace'},operations:['use_catalog'],expiresAt:new Date(0)}));
  assert.equal(await domain.authorize(uc,alias,new AbortController().signal),false);
  assert.equal(await domain.validate(uc),false);
  await assert.rejects(()=>domain.environment(uc,{}));await assert.rejects(()=>domain.query(uc,{operation:'sql.query',resource:alias,sql:'SELECT 1'},new AbortController().signal));
  await w.app.withTenant(A,s=>publishPolicy(s,ctx,{policyId:grant,workspaceId:WS,subject:{kind:'service',id:made.servicePrincipal.id},resource:{kind:'catalog',id:'workspace'},operations:['use_catalog']}));
  assert.equal(await domain.authorize(uc,alias,new AbortController().signal),true);
  assert.equal(await domain.validate(uc),true);
  const successor=await w.dataset(A,'runtime-uc-successor',schema);
  await w.app.withTenant(A,async s=>{
   await publishPolicy(s,ctx,{policyId:'manual-uc-successor',workspaceId:WS,subject:{kind:'service',id:made.servicePrincipal.id},resource:{kind:'dataset',id:successor.id},operations:['read'],allowedColumns:['answer']});
   await w.catalog.moveTable(s,WS,source.id,successor.id,ctx);
  });
  await assert.rejects(()=>domain.environment(uc,{TABLE_NAME:'table'}));assert.equal(await domain.authorize(uc,alias,new AbortController().signal),false);
  assert.equal(await domain.validate(uc),false);
  await w.app.withTenant(A,s=>hostedAppsFor(scope(s),'uc-clean',info).replaceResources(made.name,{items:[]},made.revision,'uc-clean'));
 });
});
