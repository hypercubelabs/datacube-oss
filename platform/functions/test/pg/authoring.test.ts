// DAT-125: public contract, competition, draft privacy, link integrity
// and immutable configuration in actual disposable PostgreSQL.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createRunsService } from '@datacube/runs';
import { adminContext, seedCatalogEngine } from '@datacube/runs/testing';
import { buildApp } from '../../../api/src/index.ts';
import { buildWorld, A, B, WS } from '../../../ontology/test/pg/world.ts';
import type { World } from '../../../ontology/test/pg/world.ts';
import { bindFunctionConsumer, functionConsumerNotices } from '../../src/index.ts';
let w: World, idp: TestIdp, app: ReturnType<typeof buildApp>;
const unexpected: unknown[] = [];
const ctx = () => adminContext(A, WS);
before(async () => {
 w=await buildWorld();idp=await TestIdp.start();
 const policy={versionKey:w.policyKey};
 app=buildApp({context:{readiness:[],db:w.app,runs:createRunsService({policy}),security:{identity:createIdentityService({config:idp.config()}),catalog:w.catalog,ontology:w.ontology,policy,search:w.search}},onError:e=>unexpected.push(e)});
 await w.run(A,async s=>{
  for(const subjectId of ['ana','cid'])await grantMembership(s,ctx(),{workspaceId:WS,subjectId,subjectKind:'human',groups:[]});
  await publishPolicy(s,ctx(),{policyId:'create-functions',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'function'},operations:['create']});
  await seedCatalogEngine(s,ctx(),WS,'node-22');
  await publishPolicy(s,ctx(),{policyId:'ana-pool',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'compute_pool',id:'pool-node-22'},operations:['read','execute']});
 });
});
after(async()=>{await app?.close();await idp?.stop();await w?.close();assert.deepEqual(unexpected,[]);});
const headers=(key:string,revision?:number)=>({'idempotency-key':key,...(revision?{'if-match':`"${revision}"`}:{})});
async function call(method:'GET'|'POST'|'PUT'|'PATCH',url:string,body?:unknown,head:Record<string,string>={},who='ana'){
 const token=await idp.token({sub:who,tenant:A,workspace:WS,scope:'datacube.read'});
 const r=await app.inject({method,url,headers:{authorization:`Bearer ${token}`,...(body===undefined?{}:{'content-type':'application/json'}),...head},...(body===undefined?{}:{payload:JSON.stringify(body)})});
 return {status:r.statusCode,body:JSON.parse(r.body),headers:r.headers};
}
const draft={runtime:'node-22@1',entrypoint:'risk',source:'export function risk(): number { return 80; }',parameters:[],output:{type:'integer'},configuration:{timeoutSeconds:10,memoryMiB:128}};
test('draft: persistence, If-Match, authorized replay and refusal after revocation; fixed versions and limits',async()=>{
 const c=await call('POST','/v1/ontology-functions',{apiName:'risk',displayName:'Risk',language:'typescript'},headers('create-risk'));assert.equal(c.status,201,JSON.stringify(c.body));
 const path='/v1/ontology-functions/'+c.body.id;
 const put=await call('PUT',path+'/draft',draft,headers('draft-risk',1));assert.equal(put.status,200,JSON.stringify(put.body));assert.equal(put.headers.etag,'"2"');
 assert.deepEqual((await call('GET',path+'/draft')).body,{draft,revision:2});
 assert.deepEqual((await call('PUT',path+'/draft',draft,headers('draft-risk',1))).body,put.body);
 assert.equal((await call('PUT',path+'/draft',draft,headers('stale-draft',1))).status,409);
 assert.equal((await call('PUT',path+'/draft',draft,headers('missing-match'))).status,400);
 assert.equal((await call('PUT',path+'/draft',{...draft,configuration:{timeoutSeconds:31,memoryMiB:128}},headers('over-time',2))).status,400);
 await w.run(A,async s=>{
  await publishPolicy(s,ctx(),{policyId:'read-risk',workspaceId:WS,subject:{kind:'human',id:'cid'},resource:{kind:'function',id:c.body.id},operations:['read']});
  await publishPolicy(s,ctx(),{policyId:'owner-'+c.body.id,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'function',id:c.body.id},operations:['read']});
 });
 assert.equal((await call('GET',path,undefined,{},'cid')).status,200);
 assert.equal((await call('GET',path+'/draft',undefined,{},'cid')).status,403);
 assert.equal((await call('PUT',path+'/draft',draft,headers('draft-risk',1))).status,403,'replay does not return font after losing writing');
 await w.run(A,s=>publishPolicy(s,ctx(),{policyId:'owner-'+c.body.id,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'function',id:c.body.id},operations:['read','write','publish','execute']}));
 const published=await call('POST',path+'/versions',{version:'1.0.0',...draft},headers('publish-risk',2));assert.equal(published.status,201,JSON.stringify(published.body));
 assert.deepEqual(published.body.configuration,draft.configuration);
 const execution=await call('POST',path+'/executions',{mode:'call',version:'1.0.0',arguments:{}},headers('run-risk',3));assert.equal(execution.status,202,JSON.stringify(execution.body));
 assert.equal(execution.body.usage.timeoutSeconds,10);assert.equal(execution.body.usage.memoryBytesLimit,128*1024**2);
 const budget={cpuMillis:10000,memoryBytes:256*1024**2,timeoutSeconds:30,inputBytes:262144,outputBytes:262144,egressHosts:[],maxCalls:0};
 assert.equal((await call('POST',path+'/executions',{mode:'call',version:'1.0.0',arguments:{},budget},headers('over-version',3))).status,429);
 await w.run(A,s=>bindFunctionConsumer(s,WS,c.body.id,{kind:'action',id:'inspect',name:'Inspection',version:'1.0.0',resourceKind:'action'}));
 const hidden=await call('GET',path+'/insights');assert.equal(hidden.body.usedByCount,1);assert.deepEqual(hidden.body.usedBy,[],'Consumer name without reading does not leak');
 assert.equal((await call('PATCH',path,{status:'deleted'},headers('delete-in-use',3))).status,409);
 const second=await call('POST',path+'/versions',{...draft,version:'1.1.0',source:'export function risk() { return 50; }',configuration:{timeoutSeconds:20,memoryMiB:256}},headers('publish-risk-2',3));assert.equal(second.status,201,JSON.stringify(second.body));
 const versions=await call('GET',path+'/versions');assert.deepEqual(versions.body.items.map((v:{version:string})=>v.version).sort(),['1.0.0','1.1.0']);assert.deepEqual(versions.body.items.find((v:{version:string})=>v.version==='1.0.0'),published.body);
 const notices=await w.run(A,s=>functionConsumerNotices(s,WS,'action','inspect'));assert.equal(notices[0]?.version,'1.0.0');assert.match(notices[0]?.notice??'',/1\.1\.0/);
 assert.equal((await call('PATCH',path,{status:'deprecated'},headers('deprecate-risk',4))).status,200);
 assert.equal((await call('GET',path)).body.status,'deprecated');
 assert.match((await w.run(A,s=>functionConsumerNotices(s,WS,'action','inspect')))[0]?.notice??'',/deprecated/);
 await assert.rejects(w.run(A,s=>bindFunctionConsumer(s,WS,c.body.id,{kind:'action',id:'new-consumer',name:'New',version:'1.0.0',resourceKind:'action'})));
 assert.equal((await call('POST',path+'/versions',{version:'1.2.0',...draft},headers('publish-deprecated',5))).status,409);
 const stats=await call('GET',path+'/insights');assert.equal(stats.body.running,1);assert.equal(stats.body.successfulRuns,0);assert.equal(stats.body.p95DurationMillis,null);
 assert.equal((await w.run(B,s=>s.query('SELECT * FROM ontologia.function_consumers'))).rowCount,0);
 const rls=await w.testDb.admin.query("SELECT relforcerowsecurity FROM pg_class WHERE oid='ontologia.function_consumers'::regclass");assert.equal(rls.rows[0].relforcerowsecurity,true);
});
test('delete unused saves versions/audit, hides resource and does not reuse name',async()=>{
 const c=await call('POST','/v1/ontology-functions',{apiName:'unused',displayName:'Unused',language:'typescript'},headers('create-unused'));assert.equal(c.status,201);
 const path='/v1/ontology-functions/'+c.body.id;
 assert.equal((await call('POST',path+'/versions',{version:'1.0.0',...draft},headers('publish-unused',1))).status,201);
 const del=await call('PATCH',path,{status:'deleted'},headers('delete-unused',2));assert.equal(del.status,200,JSON.stringify(del.body));
 assert.equal((await call('PATCH',path,{status:'deleted'},headers('delete-unused',2))).status,200);
 assert.equal((await call('GET',path)).status,404);assert.equal((await call('GET',path+'/versions')).status,404);
 assert.ok(!(await call('GET','/v1/ontology-functions')).body.items.some((f:{id:string})=>f.id===c.body.id));
 assert.equal((await call('POST','/v1/ontology-functions',{apiName:'unused',displayName:'Unused',language:'typescript'},headers('recreate-unused'))).status,409);
 assert.equal((await w.run(A,s=>s.query('SELECT version FROM ontologia.function_versions WHERE function_id=$1',[c.body.id]))).rowCount,1);
});
test('draft deletion requires current dono/admin and refusal active execution; replay reviled admin',async()=>{
 const made=await call('POST','/v1/ontology-functions',{apiName:'cleanupDraft',displayName:'Cleanup draft',language:'typescript'},headers('cleanup-create'));assert.equal(made.status,201);
 const id=made.body.id,path='/v1/ontology-functions/'+id;
 await w.run(A,async s=>{
  await grantMembership(s,ctx(),{workspaceId:WS,subjectId:'operator',subjectKind:'human',groups:['admin']});
  for(const who of ['cid','operator'])await publishPolicy(s,ctx(),{workspaceId:WS,policyId:'cleanup-'+who,subject:{kind:'human',id:who},resource:{kind:'function',id},operations:['read','write']});
 });
 assert.equal((await call('PATCH',path,{status:'deleted'},headers('writer-delete',1),'cid')).status,403);
 const running=await call('POST',path+'/executions',{mode:'test',draft,arguments:{}},headers('cleanup-run',1));assert.equal(running.status,202,JSON.stringify(running.body));
 const blocked=await call('PATCH',path,{status:'deleted'},headers('active-delete',1));assert.equal(blocked.status,409);assert.equal(blocked.body.details[0].field,'executions');
 const run=await call('GET','/v1/runs/'+running.body.run.id);assert.equal(run.status,200);
 // Execute the actual public cancelation port of Runs before removing Function.
 const token=await idp.token({sub:'ana',tenant:A,workspace:WS,scope:'datacube.read'});
 const canceled=await app.inject({method:'POST',url:'/v1/runs/'+running.body.run.id+'/cancel',headers:{authorization:`Bearer ${token}`,...headers('cleanup-cancel',run.body.revision)},payload:{expectedRevision:run.body.revision,reason:'user'}});assert.equal(canceled.statusCode,202,canceled.body);
 const deleted=await call('PATCH',path,{status:'deleted'},headers('admin-delete',1),'operator');assert.equal(deleted.status,200,JSON.stringify(deleted.body));
 await w.run(A,s=>grantMembership(s,ctx(),{workspaceId:WS,subjectId:'operator',subjectKind:'human',groups:[]}));
 assert.equal((await call('PATCH',path,{status:'deleted'},headers('admin-delete',1),'operator')).status,403);
 assert.equal((await call('GET',path)).status,404);
});
