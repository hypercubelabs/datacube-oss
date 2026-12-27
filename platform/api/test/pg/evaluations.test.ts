import test from 'node:test';
import assert from 'node:assert/strict';
import {isValid} from '@datacube/contracts-ts';
import {A,WS1,buildWorld} from './world.ts';

test('HTTP reviews: private contract, CAS, published version and unexecuted creation',async()=>{
 const w=await buildWorld();
 try{
  const ana=await w.token({sub:'ana',tenant:A,workspace:WS1}),bob=await w.token({sub:'bob',tenant:A,workspace:WS1});
  const send=(method:'GET'|'POST'|'PUT',url:string,body?:unknown,extra:Record<string,string>={},token=ana)=>w.fastify.inject({method,url,
   headers:{authorization:`Bearer ${token}`,...body===undefined?{}:{'content-type':'application/json'},...extra},...body===undefined?{}:{payload:JSON.stringify(body)}});
  const logic=await send('POST','/v1/logic-functions',{name:'Alvo publicado',inputs:[],blocks:[{id:'answer',kind:'llm',instruction:'Acervo fictício'}],output:{blockId:'answer'}},{'idempotency-key':'eval-function'});
  assert.equal(logic.statusCode,201,logic.body);const targetId=logic.json().ref.id;
  const publish=await send('POST',`/v1/logic-functions/${targetId}/versions`,{}, {'idempotency-key':'eval-publish','if-match':'"1"'});
  assert.equal(publish.statusCode,201,publish.body);
  const definition={name:'Suíte privada',target:{kind:'logic',id:targetId},cases:[{id:'first',name:'Primeiro',input:{kind:'logic',inputs:{}},evaluator:{kind:'contains',expected:'Acervo'}}]};
  const suiteResponse=await send('POST','/v1/evaluation-suites',definition,{'idempotency-key':'suite'});
  assert.equal(suiteResponse.statusCode,201,suiteResponse.body);assert.ok(isValid('UserEvaluationSuite',suiteResponse.json()));
  const suite=suiteResponse.json();assert.equal(suiteResponse.headers.etag,'"1"');
  const invalid=await send('POST','/v1/evaluation-suites',{...definition,cases:[{...definition.cases[0],evaluator:{kind:'contains',expected:''}}]},{'idempotency-key':'invalid'});
  assert.equal(invalid.statusCode,400,invalid.body);
  const foreign=await send('GET',`/v1/evaluation-suites/${suite.ref.id}`,undefined,{},bob);assert.equal(foreign.statusCode,404,foreign.body);
  const stale=await send('PUT',`/v1/evaluation-suites/${suite.ref.id}`,definition,{'idempotency-key':'stale','if-match':'"99"'});assert.equal(stale.statusCode,409,stale.body);
  const list=await send('GET',`/v1/evaluation-suites?targetKind=logic&targetId=${targetId}&limit=1`);assert.equal(list.statusCode,200,list.body);assert.equal(list.json().items.length,1);
  const empty=await send('GET','/v1/evaluation-suites?targetKind=studio');assert.equal(empty.statusCode,200,empty.body);assert.equal(empty.json().items.length,0);
  const runResponse=await send('POST',`/v1/evaluation-suites/${suite.ref.id}/runs`,{version:'v1'},{'idempotency-key':'run','if-match':'"1"'});
  assert.equal(runResponse.statusCode,201,runResponse.body);const run=runResponse.json();assert.ok(isValid('UserEvaluationRun',run));assert.equal(run.state,'pending');
  const noImplicit=await w.app.withTenant(A,s=>s.query('SELECT * FROM tess.logic_runs WHERE tenant_id=$1',[A]));assert.equal(noImplicit.rowCount,0);
  const invalidCommand=await send('POST',`/v1/evaluation-runs/${run.ref.id}/cases/first/execute`,{version:'v2'},{'idempotency-key':'bad-command','if-match':'"1"'});assert.equal(invalidCommand.statusCode,400,invalidCommand.body);
  const staleExecute=await send('POST',`/v1/evaluation-runs/${run.ref.id}/cases/first/execute`,{}, {'idempotency-key':'stale-execute','if-match':'"99"'});assert.equal(staleExecute.statusCode,409,staleExecute.body);
  const cancelled=await send('POST',`/v1/evaluation-runs/${run.ref.id}/cancel`,{}, {'idempotency-key':'cancel','if-match':'"1"'});assert.equal(cancelled.statusCode,200,cancelled.body);assert.equal(cancelled.json().cases[0].state,'cancelled');
  const replay=await send('POST',`/v1/evaluation-runs/${run.ref.id}/cases/first/execute`,{}, {'idempotency-key':'cancelled-replay','if-match':'"1"'});assert.equal(replay.statusCode,200,replay.body);assert.equal(replay.json().cases[0].state,'cancelled');
  const summaries=await send('GET',`/v1/evaluation-suites/${suite.ref.id}/runs`);assert.equal(summaries.statusCode,200,summaries.body);assert.ok(isValid('UserEvaluationRunPage',summaries.json()));assert.equal(summaries.json().items[0].metrics,undefined);
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT * FROM tess.logic_runs WHERE tenant_id=$1',[A]))).rowCount,0);
  const unavailable=await send('POST',`/v1/evaluation-suites/${suite.ref.id}/runs`,{version:'v999'},{'idempotency-key':'missing-version','if-match':'"1"'});assert.equal(unavailable.statusCode,404,unavailable.body);
 }finally{await w.close();}
});

// Real HTTP transport with controlled response. It does not measure external model quality.
test('HTTP reviews: Real Logic/ModelRouter, observed usage and replay without new cost or proposal',async()=>{
 const {canary,chatReply,labEgress,reply}=await import('@datacube/ai-router/testing');
 const {createLlamaTransport,createModelRouter}=await import('@datacube/ai-router');
 const {publishPolicy}=await import('@datacube/policy');
 const {createSearchService}=await import('@datacube/search');
 const {buildApp}=await import('../../src/index.ts');
 const {installer}=await import('./world.ts');
 const local=await canary((_request,response)=>reply(response,chatReply('Acervo fictício: análise humana.',{prompt_tokens:11,completion_tokens:6})));
 const w=await buildWorld().catch(async error=>{await local.close();throw error;});
 const models=createModelRouter({db:w.app,policy:{versionKey:w.cursorKey},transports:{local:createLlamaTransport({egress:labEgress([local.port])})}});
 const api=buildApp({context:{readiness:[],db:w.app,models,security:{identity:w.identity,policy:{versionKey:w.cursorKey},catalog:w.catalog,ontology:w.ontology,actions:w.actions,
  search:createSearchService({cursorKey:w.cursorKey,policyVersionKey:w.cursorKey})}}});
 try{
  const context={actor:installer(A),requestId:'evaluations-http'};
  await w.app.withTenant(A,async s=>{
   for(const kind of ['provider','model','routing-policy'])await publishPolicy(s,context,{policyId:`eval-admin-${kind}`,workspaceId:WS1,subject:{kind:'human',id:'carol'},resource:{kind},operations:['create','read','write']});
   await publishPolicy(s,context,{policyId:'eval-ana-model',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'model'},operations:['invoke','read']});
  });
  const ana=await w.token({sub:'ana',tenant:A,workspace:WS1}),carol=await w.token({sub:'carol',tenant:A,workspace:WS1});
  const send=(method:'GET'|'POST',url:string,body?:unknown,extra:Record<string,string>={},token=ana)=>api.inject({method,url,
   headers:{authorization:`Bearer ${token}`,...body===undefined?{}:{'content-type':'application/json'},...extra},...body===undefined?{}:{payload:JSON.stringify(body)}});
  const provider=await send('POST','/v1/providers',{id:'eval-local',kind:'local',endpoint:local.endpoint,regions:['local'],retention:'none',allowed:true},{'idempotency-key':'provider'},carol);
  assert.equal(provider.statusCode,201,provider.body);
  const model=await send('POST','/v1/models',{id:'tess-llm',provider:provider.json().ref,providerModelId:'fictional-fixture',providerRevision:null,reproducibility:'provider_unversioned',capabilities:['text'],contextTokens:100000,price:{currency:'USD',inputPerMillion:'1',outputPerMillion:'2',observedAt:'2026-10-30T12:00:00Z'},allowed:true},{'idempotency-key':'model'},carol);
  assert.equal(model.statusCode,201,model.body);
  const policy=await send('POST','/v1/routing-policies',{id:'default',mode:'rules',allowedModels:[model.json().ref],regions:['local'],retention:'none',externalContextAllowed:true,budgetUsd:'1',rules:{pinnedByMode:{ask:'tess-llm'}}},{'idempotency-key':'policy'},carol);
  assert.equal(policy.statusCode,201,policy.body);
  const fn=await send('POST','/v1/logic-functions',{name:'Pesquisa fictícia',inputs:[],blocks:[{id:'answer',kind:'llm',instruction:'Responda sobre o acervo fictício e análise humana.'}],output:{blockId:'answer'}},{'idempotency-key':'logic'});
  assert.equal(fn.statusCode,201,fn.body);const id=fn.json().ref.id;
  const published=await send('POST',`/v1/logic-functions/${id}/versions`,{}, {'idempotency-key':'publish','if-match':'"1"'});assert.equal(published.statusCode,201,published.body);
  const suite=await send('POST','/v1/evaluation-suites',{name:'Canário HTTP',target:{kind:'logic',id},cases:[{id:'first',name:'Texto observado',input:{kind:'logic',inputs:{}},evaluator:{kind:'exact',expected:'Acervo fictício: análise humana.'}}]},{'idempotency-key':'suite'});
  assert.equal(suite.statusCode,201,suite.body);
  const started=await send('POST',`/v1/evaluation-suites/${suite.json().ref.id}/runs`,{version:'v1'},{'idempotency-key':'run','if-match':'"1"'});
  assert.equal(started.statusCode,201,started.body);assert.equal(local.observed.calls,0);
  const runId=started.json().ref.id;
  const executed=await send('POST',`/v1/evaluation-runs/${runId}/cases/first/execute`,{}, {'idempotency-key':'execute','if-match':'"1"'});
  assert.equal(executed.statusCode,200,executed.body);const run=executed.json();assert.ok(isValid('UserEvaluationRun',run));
  assert.equal(run.state,'completed');assert.equal(run.cases[0].state,'passed');assert.equal(run.cases[0].output,'Acervo fictício: análise humana.');
  assert.equal(run.metrics.inputTokens,11);assert.equal(run.metrics.outputTokens,6);assert.equal(run.cases[0].modelInvocations.length,1);assert.equal(local.observed.calls,1);
  const replay=await send('POST',`/v1/evaluation-runs/${runId}/cases/first/execute`,{}, {'idempotency-key':'new-key','if-match':'"1"'});
  assert.equal(replay.statusCode,200,replay.body);assert.equal(local.observed.calls,1);
  const ownerRun=await w.app.withTenant(A,s=>s.query<{logic_run_id:string}>('SELECT logic_run_id FROM tess.logic_runs WHERE tenant_id=$1',[A]));
  assert.equal(ownerRun.rows.length,1);
  const forbidden=await send('POST',`/v1/logic-runs/${ownerRun.rows[0]!.logic_run_id}/proposals`,{blockId:'answer'}, {'idempotency-key':'forbidden','if-match':'"2026-10-30T12:00:00.000Z"'});
  assert.equal(forbidden.statusCode,404,forbidden.body);
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT * FROM acoes.proposals WHERE tenant_id=$1',[A]))).rowCount,0);
 }finally{try{await api.close();}finally{try{await w.close();}finally{await local.close();}}}
});
