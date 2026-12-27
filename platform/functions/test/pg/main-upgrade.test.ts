// Real upgrade: fonts from the previous version create and execute the base; fonts from this branch migrate and run the same base.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, join, dirname, sep } from 'node:path';
import pg from 'pg';
import { migrate, createDatabase, enableAppLogin, loadMigrations } from '../../../db/src/index.ts';
import { createCatalogService, Denied, unwrap } from '../../../catalog/src/index.ts';
import { createOntologyService } from '../../../ontology/src/index.ts';
import { createIdentityService } from '../../../identity/src/index.ts';
import { TestIdp } from '../../../identity/src/testing.ts';
import { createSearchService } from '../../../search/src/index.ts';
import type { OntologyFunctionExecution } from '../../../contracts-ts/src/index.ts';
import { createRunsService, createWorkScanner, noPublication, registerRuntimeVersion } from '../../../runs/src/index.ts';
import { adminContext } from '../../../runs/src/testing.ts';
import { identityOf } from '../../../runs/test/pg/world.ts';
import { createQueriesService, createQueryResultPublisher, expandFunctionCalls } from '../../../queries/src/index.ts';
import { createFunctionsService, createFunctionPublisher, createFunctionResultSink, createFunctionParameters } from '../../src/index.ts';
import { buildApp } from '../../../api/src/index.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { dockerSandbox } from '../../../../workers/dispatcher/src/sandbox.ts';
import { createDockerClient } from '../../../../workers/dispatcher/src/docker-client.ts';
import { createDockerProxy } from '../../../../workers/dispatcher/src/docker-proxy.ts';
import { loadProfiles, libsDirsFromEnv } from '../../../../workers/dispatcher/src/profiles.ts';

const root=fileURLToPath(new URL('../../../../',import.meta.url));
// Select a reliable revision prior to exercised migrations.
const baseline=process.env.DATACUBE_UPGRADE_BASE ?? '';
if(baseline&&!/^[a-f0-9]{40}$/.test(baseline))throw new Error('DATACUBE_UPGRADE_BASE must be a full SHA.');
test('migrates the previous version preserving Functions and UDF', {skip:baseline ? false : 'Defina DATACUBE_UPGRADE_BASE para o ensaio de migração',timeout:180_000},async()=>{
 const local=resolve(root,'.local');mkdirSync(local,{recursive:true});
 const snapshot=mkdtempSync(join(local,'main-upgrade-')), links:string[]=[];
 let state:any, admin:pg.Pool|undefined, app:ReturnType<typeof createDatabase>|undefined, scanner:ReturnType<typeof createWorkScanner>|undefined, proxy:ReturnType<typeof createDockerProxy>|undefined, idp:TestIdp|undefined, api:ReturnType<typeof buildApp>|undefined;
 try {
  const archive=join(snapshot,'baseline.tar');
  execFileSync('git',['archive','--format=tar',`--output=${archive}`,baseline,'platform','workers','adapters','contracts'],{cwd:root,windowsHide:true});
  execFileSync('tar',['-xf',archive,'-C',snapshot],{windowsHide:true});
  const modules=join(snapshot,'platform','node_modules');mkdirSync(join(modules,'@datacube'),{recursive:true});
  for(const name of readdirSync(join(root,'platform','node_modules')))if(name!=='@datacube'){
   const path=join(modules,name);symlinkSync(join(root,'platform','node_modules',name),path,'junction');links.push(path);
  }
  const workspaces=JSON.parse(readFileSync(join(snapshot,'platform','package.json'),'utf8')).workspaces as string[];
  for(const path of workspaces){const folder=join(snapshot,'platform',path),name=JSON.parse(readFileSync(join(folder,'package.json'),'utf8')).name;const link=join(modules,name);symlinkSync(folder,link,'junction');links.push(link);}
  const script=join(snapshot,'platform/functions/test/support/main-upgrade-seed.ts');mkdirSync(dirname(script),{recursive:true});copyFileSync(resolve(root,'platform/functions/test/support/main-upgrade-seed.ts'),script);
  const statePath=join(snapshot,'upgrade-state.json');
  // The previous copy comes from git, without libraries (ignored by git): uses those of this tree, unless the environment already points others.
  const libsEnv={...process.env,DATACUBE_DUCKDB_LIBS:process.env.DATACUBE_DUCKDB_LIBS??resolve(root,'adapters/engines/duckdb/libs'),DATACUBE_PYTHON_DATA_LIBS:process.env.DATACUBE_PYTHON_DATA_LIBS??resolve(root,'adapters/runtimes/python-3.12-data/libs')};
  const seedLog=execFileSync(process.execPath,[script,statePath],{cwd:snapshot,env:libsEnv,encoding:'utf8',timeout:90_000,windowsHide:true});
  assert.match(seedLog,/3\/3 com recibo/);
  state=JSON.parse(readFileSync(statePath,'utf8'));
  const applied=(await migrate(state.adminUrl)).applied;
  // The upgrade applies exactly what the current main has more than the previous version; the five of this proof are among them (the list grows with the main).
  const baselineNames=new Set(loadMigrations(join(snapshot,'platform','db','migrations')).map(m=>m.name));
  assert.deepEqual(applied,loadMigrations().map(m=>m.name).filter(name=>!baselineNames.has(name)));
  for(const name of ['fundacao/0061_runtime_references.sql','ontologia/0004_action_edits.sql','ontologia/0011_function_current_reads.sql','ontologia/0012_function_authoring.sql','acoes/0032_action_rules.sql'])assert.ok(applied.includes(name),name);
  admin=new pg.Pool({connectionString:state.adminUrl});
  app=createDatabase({connectionString:state.adminUrl});
  // The application uses datacube_app (RLS and normal privileges), also on the updated basis.
  const appUrl=new URL(state.adminUrl);appUrl.username='datacube_app';appUrl.password=randomBytes(24).toString('hex');
  await enableAppLogin(admin,appUrl.password);await app.close();app=createDatabase({connectionString:appUrl.toString()});
  const policy={versionKey:Buffer.from(state.policyKey,'base64')}, tenant='upgrade', ws='ws-1',ctx={requestId:'upgrade-new'};
  const who=identityOf(tenant,'ana',{workspaceId:ws,groups:['users']});
  const catalog=createCatalogService({cursorKey:policy.versionKey,policy});
  const ontology=createOntologyService({cursorKey:policy.versionKey,policy,catalog});
  const runs=createRunsService({policy,publisher:createFunctionPublisher(createQueryResultPublisher(noPublication,{catalog,policy}),policy,ontology)});
  const functions=createFunctionsService({runs,ontology,policy}),queries=createQueriesService({runs,catalog,policy});
  assert.deepEqual((await admin.query('SELECT name,version,descriptor FROM fundacao.runtime_versions ORDER BY name,version')).rows,state.descriptors);
  assert.deepEqual((await admin.query("SELECT artifact_id,version,manifest,content FROM fundacao.artifacts WHERE kind='function' ORDER BY artifact_id,version")).rows,state.artifacts);
  for(const descriptor of state.descriptors)await app.withTenant(tenant,s=>registerRuntimeVersion(s,adminContext(tenant,ws),descriptor.descriptor));
  await assert.rejects(app.withTenant(tenant,s=>registerRuntimeVersion(s,adminContext(tenant,ws),{...state.descriptors[0].descriptor,image:'python@sha256:'+'f'.repeat(64)})),(error:any)=>error.status===409);
  idp=await TestIdp.start();api=buildApp({context:{readiness:[],db:app,runs,security:{identity:createIdentityService({config:idp.config()}),catalog,ontology,policy,search:createSearchService({cursorKey:policy.versionKey,policyVersionKey:policy.versionKey})}}});
  const token=await idp.token({sub:'ana',tenant,workspace:ws,scope:'datacube.read'});
  for(const id of state.history){const response:{statusCode:number}=await api.inject({method:'GET',url:'/v1/ontology-function-executions/'+id,headers:{authorization:'Bearer '+token}});assert.equal(response.statusCode,404,'history without original IDs rejected by API');}
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM ontologia.function_executions')).rows[0].n,2,'no history deleted');
  const executions=[];
  for(const id of state.ids)executions.push(await app.withTenant(tenant,async s=>unwrap(await functions.execute(s,who,id,{mode:'call',version:'1.0.0',arguments:{n:{type:'integer',value:'3'}}},2,'new-'+id,ctx))));
  const queryRun=await app.withTenant(tenant,s=>queries.run(s,who,{query:state.queryRef,parameters:{},budget:{cpuMillis:10000,memoryBytes:256*1024**2,timeoutSeconds:30,inputBytes:1048576,outputBytes:65536,egressHosts:[],maxCalls:0}},'new-query',ctx));assert.ok(queryRun.ok);
  const profiles=loadProfiles(root,{libsDirs:libsDirsFromEnv(process.env)});
  proxy=createDockerProxy({upstream:{socketPath:process.env.DATACUBE_DOCKER_SOCKET??(process.platform==='win32'?'//./pipe/docker_engine':'/var/run/docker.sock')},profiles});
  scanner=createWorkScanner({connectionString:state.systemUrl});
  const client=createDockerClient(await proxy.listen({host:'127.0.0.1',port:0}));
  const dispatcher=createDispatcher({db:app,runs,scanner,secrets:null,profiles,sandbox:dockerSandbox(client),actor:{subjectId:'svc-dispatcher',workerId:'dc110-upgrade-new'},maxParallel:1,results:createFunctionResultSink({db:app,subject:'svc-dispatcher',runs}),functionParameters:createFunctionParameters({db:app,subject:'svc-dispatcher',ontology,policy}),transformSource:(_scope,_spec,source)=>app!.withTenant(tenant,s=>expandFunctionCalls(source,name=>catalog.functionForCall(s,who,name,ctx),{subject:'ana',groups:['users']},{pythonUdfs:true,pythonRuntime:'python-3.12-data@1'}))});
  for(let n=0;n<5;n++){await dispatcher.tick();await dispatcher.idle();}
  for(const [index,execution] of executions.entries()){const doc:OntologyFunctionExecution|Denied=await app.withTenant(tenant,s=>functions.execution(s,who,execution.id,ctx));assert.ok(!(doc instanceof Denied));assert.equal(doc.state,'succeeded',JSON.stringify(doc));assert.deepEqual(doc.result,{type:'integer',value:{type:'integer',value:index===0?'5':'6'}});}
  const run=await app.withTenant(tenant,s=>runs.getRun(s,who,queryRun.value.run.ref.id,ctx));assert.ok(run.ok);assert.equal(run.value.state,'succeeded',JSON.stringify(run));
  assert.deepEqual((await admin.query('SELECT name,version,descriptor FROM fundacao.runtime_versions ORDER BY name,version')).rows,state.descriptors);
 }finally{
  await api?.close();await idp?.stop();await scanner?.close();await proxy?.close();await app?.close();await admin?.end();
  if(state){const maintenance=new pg.Client({connectionString:process.env.DATACUBE_TEST_PG_ADMIN_URL});await maintenance.connect();try{assert.match(state.name,/^dc_test_[a-f0-9]+$/);await maintenance.query(`DROP DATABASE ${state.name} WITH (FORCE)`);}finally{await maintenance.end();}}
  for(const path of links.reverse())unlinkSync(path);
  assert.ok(resolve(snapshot).startsWith(local+sep));rmSync(snapshot,{recursive:true,force:true});
 }
});
