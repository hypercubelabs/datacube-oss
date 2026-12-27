// Executed on frozen sources of the previous version; saves data by the code of that main.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTestDb } from '../../../db/test/pg/helpers.ts';
import { createCatalogService, createFunctionsService as catalogFunctions, unwrap } from '../../../catalog/src/index.ts';
import { createOntologyService } from '../../../ontology/src/index.ts';
import { grantMembership } from '../../../identity/src/index.ts';
import { publishPolicy } from '../../../policy/src/index.ts';
import { createRunsService, createWorkScanner, noPublication, registerArtifact } from '../../../runs/src/index.ts';
import { adminContext, seedCatalogEngine } from '../../../runs/src/testing.ts';
import { identityOf } from '../../../runs/test/pg/world.ts';
import { createQueriesService, createQueryResultPublisher, expandFunctionCalls } from '../../../queries/src/index.ts';
import { createFunctionsService, createFunctionPublisher, createFunctionResultSink } from '../../src/index.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { dockerSandbox } from '../../../../workers/dispatcher/src/sandbox.ts';
import { createDockerClient } from '../../../../workers/dispatcher/src/docker-client.ts';
import { createDockerProxy } from '../../../../workers/dispatcher/src/docker-proxy.ts';
import { loadProfiles, libsDirsFromEnv } from '../../../../workers/dispatcher/src/profiles.ts';

const root=fileURLToPath(new URL('../../../../',import.meta.url));
const policy={versionKey:randomBytes(32)}, tenant='upgrade', ws='ws-1', ctx={requestId:'upgrade-seed'};
const who=identityOf(tenant,'ana',{workspaceId:ws,groups:['users']});
const db=await createTestDb(), app=db.openApp(), admin=adminContext(tenant,ws);
const catalog=createCatalogService({cursorKey:randomBytes(32),policy});
const ontology=createOntologyService({cursorKey:randomBytes(32),policy,catalog});
const legacyPublisher=createFunctionPublisher as unknown as (...args:any[])=>ReturnType<typeof createFunctionPublisher>;
const runs=createRunsService({policy,publisher:legacyPublisher(createQueryResultPublisher(noPublication,{catalog,policy}),policy)});
const functions=createFunctionsService({runs,ontology,policy});
const queries=createQueriesService({runs,catalog,policy});
const profiles=loadProfiles(root,{libsDirs:libsDirsFromEnv(process.env)});
const proxy=createDockerProxy({upstream:{socketPath:process.env.DATACUBE_DOCKER_SOCKET??(process.platform==='win32'?'//./pipe/docker_engine':'/var/run/docker.sock')},profiles});
const scanner=createWorkScanner({connectionString:db.systemUrl});
try {
 await app.withTenant(tenant,async s=>{
  await grantMembership(s,admin,{workspaceId:ws,subjectId:'ana',subjectKind:'human',groups:['users']});
  await grantMembership(s,admin,{workspaceId:ws,subjectId:'svc-dispatcher',subjectKind:'service',groups:[]});
  for(const engine of ['python-sandbox','duckdb','python-data','duckdb-data','node-22']) await seedCatalogEngine(s,admin,ws,engine);
  for(const kind of ['function','query'])await publishPolicy(s,admin,{policyId:'upgrade-'+kind,workspaceId:ws,subject:{kind:'human',id:'ana'},resource:{kind},operations:['create','read','write','execute','publish']});
  for(const [kind,id] of [['catalog','workspace'],['schema','workspace.default']] as const)await publishPolicy(s,admin,{policyId:'upgrade-'+kind,workspaceId:ws,subject:{kind:'human',id:'ana'},resource:{kind,id},operations:['read','create_function']});
  await catalog.ensureDefaultNamespaces(s,ws,{principal:who.principal,...ctx});
 });
 const drafts=[
  {apiName:'upgradePython',language:'python',runtime:'python-3.12-data@1',source:'import numpy\ndef calcular(n):\n return int(numpy.add(n, 2))',entrypoint:'calcular'},
  {apiName:'upgradeNode',language:'typescript',runtime:'node-22@1',source:'export function calcular(n: number): number { return n * 2; }',entrypoint:'calcular'},
 ] as const;
 const ids:string[]=[];
 for(const draft of drafts) await app.withTenant(tenant,async s=>{
  const fn=unwrap(await functions.create(s,who,{apiName:draft.apiName,displayName:draft.apiName,language:draft.language},'create-'+draft.apiName,ctx));ids.push(fn.id);
  unwrap(await functions.publish(s,who,fn.id,{version:'1.0.0',runtime:draft.runtime,source:draft.source,entrypoint:draft.entrypoint,parameters:[{name:'n',type:'integer'}],output:{type:'integer'}},1,'publish-'+fn.id,ctx));
  unwrap(await functions.execute(s,who,fn.id,{mode:'call',version:'1.0.0',arguments:{n:{type:'integer',value:'3'}}},2,'execute-'+fn.id,ctx));
 });
 const fns=catalogFunctions({policy,register:(s,input)=>registerArtifact(s,{actor:input.actor,requestId:input.requestId},{manifest:input.manifest,content:input.content})});
 const query=await app.withTenant(tenant,async s=>{
  unwrap(await fns.save(s,who,'workspace','default','upgrade_udf',{language:'python',runtime:'python-3.12-data@1',parameters:[{name:'n',type:'integer'}],returnType:'integer',body:'import numpy\nreturn int(numpy.add(n, 4))'},null,'upgrade-udf',ctx));
  return unwrap(await queries.save(s,who,{queryId:'upgrade-query',sql:'SELECT workspace.default.upgrade_udf(3) AS n',dialect:'duckdb',parameters:null,datasets:[]},'save-query',ctx));
 });
 const broken=await app.withTenant(tenant,async s=>{
  unwrap(await fns.save(s,who,'workspace','default','upgrade_broken',{language:'python',runtime:'python-3.12-data@1',parameters:[{name:'n',type:'integer'}],returnType:'integer',body:"raise ValueError('upgrade-baseline-error')"},null,'upgrade-broken',ctx));
  const saved=unwrap(await queries.save(s,who,{queryId:'upgrade-broken-query',sql:'SELECT workspace.default.upgrade_broken(3) AS n',dialect:'duckdb',parameters:null,datasets:[]},'save-broken-query',ctx));
  const run=await queries.run(s,who,{query:saved.ref,parameters:{},budget:{cpuMillis:10000,memoryBytes:256*1024**2,timeoutSeconds:30,inputBytes:1048576,outputBytes:65536,egressHosts:[],maxCalls:0}},'run-broken-query',ctx);assert.ok(run.ok);return run.value.run.ref.id;
 });
 // Publications end before admission: the upgrade test does not change the policy between admitting and publishing a result.
 const queryRun=await app.withTenant(tenant,s=>queries.run(s,who,{query:query.ref,parameters:{},budget:{cpuMillis:10000,memoryBytes:256*1024**2,timeoutSeconds:30,inputBytes:1048576,outputBytes:65536,egressHosts:[],maxCalls:0}},'run-query',ctx));assert.ok(queryRun.ok);
 const client=createDockerClient(await proxy.listen({host:'127.0.0.1',port:0}));
 const dispatcher=createDispatcher({db:app,runs,scanner,secrets:null,profiles,sandbox:dockerSandbox(client),actor:{subjectId:'svc-dispatcher',workerId:'dc110-upgrade-old'},maxParallel:1,results:createFunctionResultSink({db:app,subject:'svc-dispatcher',runs}),transformSource:(_scope,_spec,source)=>app.withTenant(tenant,s=>expandFunctionCalls(source,name=>catalog.functionForCall(s,who,name,ctx),{subject:'ana',groups:['users']},{pythonUdfs:true,pythonRuntime:'python-3.12-data@1'}))});
 for(let n=0;n<5;n++){await dispatcher.tick();await dispatcher.idle();}
 const states=(await db.admin.query('SELECT run_id, state, failure FROM fundacao.runs')).rows;assert.equal(states.length,4);assert.equal(states.filter(r=>r.state==='succeeded').length,3,JSON.stringify(states));
 const oldError=states.find(r=>r.run_id===broken);assert.equal(oldError.state,'failed');assert.equal(oldError.failure.status,422);assert.equal(oldError.failure.code,'invalid_schema','play the main token before upgrade');
 const descriptors=(await db.admin.query('SELECT name,version,descriptor FROM fundacao.runtime_versions ORDER BY name,version')).rows;
 const artifacts=(await db.admin.query("SELECT artifact_id,version,manifest,content FROM fundacao.artifacts WHERE kind='function' ORDER BY artifact_id,version")).rows;
 const history=(await db.admin.query('SELECT execution_id FROM ontologia.function_executions ORDER BY execution_id')).rows.map(r=>r.execution_id);
 writeFileSync(process.argv[2]!,JSON.stringify({name:db.name,adminUrl:db.adminUrl,systemUrl:db.systemUrl,policyKey:policy.versionKey.toString('base64'),ids,descriptors,artifacts,history,queryRef:query.ref}));
 console.log('main d5010d7a: Python Function, TypeScript Function and query UDF executed; 3/3 with receipt. Python exception reproduced as 422 invalid_schema.');
 await app.close();await db.admin.end();
}catch(error){await db.drop();throw error;}finally{await scanner.close();await proxy.close();}
