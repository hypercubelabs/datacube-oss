import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import type {LogicalSchema,TypedValue} from '@datacube/contracts-ts';
import {ensureWorkspaceHome} from '@datacube/catalog';
import {buildApp,modules} from '../../../api/src/index.ts';
import {createIdentityService,grantMembership} from '../../../identity/src/index.ts';
import {TestIdp} from '../../../identity/src/testing.ts';
import {createSearchService} from '../../../search/src/index.ts';
import {publishPolicy} from '../../../policy/src/index.ts';
import {selectRun} from '@datacube/runs';
import {adminContext} from '../../../runs/src/testing.ts';
import {fakeBackend} from '../../../../workers/dispatcher/test/support/fake-backend.ts';
import {buildTableWorld,A,WS} from '../../../../workers/dispatcher/test/support/tabelas.ts';
import {profileFromAdapter} from '../../../../workers/dispatcher/src/profiles.ts';
import {createDockerProxy} from '../../../../workers/dispatcher/src/docker-proxy.ts';
import {createDockerClient} from '../../../../workers/dispatcher/src/docker-client.ts';
import {dockerSandbox} from '../../../../workers/dispatcher/src/sandbox.ts';
import {createRegisteredModelsService,createExperimentsService} from '../../src/index.ts';
import {acceptForecast,ForecastResultRejected} from '../../src/forecasts.ts';

test('Forecasting trains in the worker with authorized snapshot and publishes the confirmed result', {timeout:120000},async()=>{
 const volume=process.env.DATACUBE_TEST_FORECAST_WORKER;
 assert.ok(volume,'Configure disposable Worker Docker volume');
 const adapter=JSON.parse(readFileSync(new URL('../../../../adapters/engines/python-sandbox/adapter.json',import.meta.url),'utf8'));
 const profile=profileFromAdapter(adapter,fileURLToPath(new URL('../../../../',import.meta.url)));
 profile.workerDir=volume;
 const proxy=createDockerProxy({upstream:{socketPath:process.platform==='win32'?'//./pipe/dockerDesktopLinuxEngine':'/var/run/docker.sock'},profiles:[profile]});
 const execute=dockerSandbox(createDockerClient(await proxy.listen({host:'127.0.0.1',port:0})));
 const world=await buildTableWorld(await fakeBackend(),{profiles:[profile],sandbox:execute,results:{
  accept:(scope,spec,value)=>world.app.withTenant(scope.tenantId,s=>acceptForecast(s,scope,spec,value)),
 }});
 const idp=await TestIdp.start();
 const policy={versionKey:world.policyKey,now:()=>world.clock.current},runs=world.runs.runs;
 const dependencies={catalog:world.catalog,policy,cursorKey:world.policyKey,now:()=>world.clock.current};
 const experiments=createExperimentsService({...dependencies,runs,models:createRegisteredModelsService(dependencies)});
 const api=buildApp({modules:modules.filter(module=>module.name==='experiments'),context:{
  readiness:[],db:world.app,runs,experiments,security:{policy,catalog:world.catalog,identity:createIdentityService({config:idp.config()}),search:createSearchService({cursorKey:world.policyKey,policyVersionKey:world.policyKey})},
 }});
 try{
  const admin=adminContext(A,WS);
  const schema:LogicalSchema={schemaVersion:'1',columns:[{name:'day',type:'date',nullable:false},{name:'value',type:'integer',nullable:false}]};
  const rows:TypedValue[][]=Array.from({length:20},(_,n)=>[{type:'date',value:'2026-01-'+String(n+1).padStart(2,'0')},{type:'integer',value:String(n)}]);
  const dataset=await world.dataset('Forecast proof',{schema,rows});
  await world.app.withTenant(A,async s=>{
   for(const subjectId of ['forecaster','other']){
    await grantMembership(s,admin,{workspaceId:WS,subjectId,subjectKind:'human',groups:[]});
    await ensureWorkspaceHome(s,WS,{subjectId,email:subjectId+'@example.invalid'},{principal:admin.actor,requestId:admin.requestId});
   }
   for(const [kind,operations] of [['dataset',['read']],['pipeline',['execute']],['compute_pool',['read','execute']],['ml-experiment',['read','write']],['tracking-run',['read','write']]] as const){
    await publishPolicy(s,admin,{workspaceId:WS,policyId:'forecast-'+kind,subject:{kind:'human',id:'forecaster'},resource:{kind},operations:[...operations],allowedColumns:['day','value']});
   }
  });
  const send=async(method:'GET'|'POST',url:string,sub:string,body?:object)=>api.inject({method,url,headers:{
   authorization:'Bearer '+await idp.token({sub,tenant:A,workspace:WS}),'idempotency-key':'forecast-proof-key',
  },...(body?{payload:body}:{})});
  const request={name:'Trend proof',dataset:dataset.id,timeColumn:'day',targetColumn:'value',seriesColumns:[],frequency:'day',horizon:2};
  assert.equal((await send('POST','/v1/tracking/forecasts','other',request)).statusCode,404);
  const created=await send('POST','/v1/tracking/forecasts','forecaster',request);
  assert.equal(created.statusCode,202,created.body);
  const id=created.json().id;
  assert.equal((await send('POST','/v1/tracking/forecasts','forecaster',request)).json().id,id);
  const path='/v1/tracking/forecasts/'+id;
  assert.equal(created.headers.location,path);
  assert.equal((await send('GET',path,'other')).statusCode,404);
  await world.dispatcher.tick();
  await world.dispatcher.idle();
  const finished=await send('GET',path,'forecaster');
  assert.equal(finished.statusCode,200,finished.body);
  const proof=finished.json();
  assert.equal(proof.state,'succeeded',JSON.stringify({proof,events:world.events}));
  assert.deepEqual(proof.result.series[0].forecasts.map((point:{value:number})=>point.value),[20,21]);
  assert.equal(proof.result.series[0].model,'drift');
  assert.equal(proof.result.series[0].mae,0);
  assert.ok(proof.trackingRunId);
  const listed=await send('GET','/v1/tracking/forecasts','forecaster');
  assert.equal(listed.statusCode,200,listed.body);
  assert.deepEqual(listed.json().items.map((item:{id:string})=>item.id),[id]);
  assert.equal(listed.json().items[0].result,null);
  const tracking=await send('GET','/v1/tracking/runs/'+proof.trackingRunId,'forecaster');
  assert.equal(tracking.statusCode,200,tracking.body);
  assert.equal(tracking.json().run.state,'FINISHED');
  assert.equal(tracking.json().run.statusOrigin,'execution');
  await assert.rejects(world.app.withTenant(A,async s=>{
   const execution=await selectRun(s,WS,proof.execution.id);
   assert.ok(execution);
   await acceptForecast(s,{tenantId:A,workspaceId:WS,runId:proof.execution.id,attemptId:'obsolete-attempt'},execution.spec,proof.result);
  }),ForecastResultRejected);
  await world.app.withTenant(A,s=>publishPolicy(s,admin,{
   workspaceId:WS,policyId:'forecast-dataset',subject:{kind:'human',id:'forecaster'},resource:{kind:'dataset'},
   operations:['read'],allowedColumns:['day','value'],expiresAt:new Date(0),
  }));
  assert.equal((await send('GET',path,'forecaster')).statusCode,404);
 } finally {await api.close();await idp.stop();await world.close();await proxy.close();}
});
