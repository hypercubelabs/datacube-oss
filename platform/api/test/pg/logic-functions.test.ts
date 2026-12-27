import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {publishPolicy} from '@datacube/policy';
import {createSearchService} from '@datacube/search';
import {createLlamaTransport,createModelRouter} from '@datacube/ai-router';
import {canary,chatReply,labEgress,reply} from '@datacube/ai-router/testing';
import {createSemanticSource,processSemanticWork,SEMANTIC_MODEL_DIGEST} from '@datacube/ai-tess';
import type {ResolvedIdentity} from '@datacube/identity';
import {buildApp} from '../../src/index.ts';
import {A,WS1,buildWorld,installer} from './world.ts';

// The transport is real HTTP loopback, with controlled response: this test covers
// composition/permission and does not evaluate the quality of an external LLM.
test('HTTP Logic: Real modelo/semantic by ports, CAS and private receipts revalidated including gross origin',async()=>{
 const local=await canary((_request,response)=>reply(response,chatReply('Resumo fictício do acervo para análise humana.',{prompt_tokens:12,completion_tokens:8})));
 const w=await buildWorld().catch(async error=>{await local.close();throw error;});
 const models=createModelRouter({db:w.app,policy:{versionKey:w.cursorKey},
  transports:{local:createLlamaTransport({egress:labEgress([local.port])})}});
 // The router must exist before registering administrative routes:
 // transportes/egress are the same as used by Logic execution.
 const api=buildApp({context:{readiness:[],db:w.app,models,security:{identity:w.identity,
  policy:{versionKey:w.cursorKey},catalog:w.catalog,ontology:w.ontology,actions:w.actions,
  search:createSearchService({cursorKey:w.cursorKey,policyVersionKey:w.cursorKey})}}});
 let stop=false,pumping:Promise<void>|undefined;
 try{
  const context={actor:installer(A),requestId:'logic-http'};
  await w.app.withTenant(A,async s=>{
   for(const kind of ['provider','model','routing-policy'])await publishPolicy(s,context,{policyId:`logic-admin-${kind}`,workspaceId:WS1,subject:{kind:'human',id:'carol'},resource:{kind},operations:['create','read','write']});
   await publishPolicy(s,context,{policyId:'logic-ana-model',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'model'},operations:['invoke','read']});
   await publishPolicy(s,context,{policyId:'logic-ana-receipts',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'model-invocation'},operations:['read']});
   await publishPolicy(s,context,{policyId:'logic-bob-read-any',workspaceId:WS1,subject:{kind:'human',id:'bob'},resource:{kind:'model-invocation'},operations:['read','read-any']});
   await publishPolicy(s,context,{policyId:'logic-document',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'knowledge-chunk',id:'logic-doc'},operations:['create','read','write']});
   await publishPolicy(s,context,{policyId:'logic-index-create',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'semantic-index'},operations:['create']});
  });
  const ana=await w.token({sub:'ana',tenant:A,workspace:WS1}),carol=await w.token({sub:'carol',tenant:A,workspace:WS1}),bob=await w.token({sub:'bob',tenant:A,workspace:WS1});
  const send=(method:'GET'|'POST'|'PUT',url:string,body?:unknown,extra:Record<string,string>={},token=ana)=>api.inject({method,url,headers:{authorization:`Bearer ${token}`,...(body===undefined?{}:{'content-type':'application/json'}),...extra},...(body===undefined?{}:{payload:JSON.stringify(body)})});
  const provider=await send('POST','/v1/providers',{id:'logic-local',kind:'local',endpoint:local.endpoint,regions:['local'],retention:'none',allowed:true},{'idempotency-key':'logic-provider'},carol);
  assert.equal(provider.statusCode,201,provider.body);
  const model=await send('POST','/v1/models',{id:'tess-llm',provider:provider.json().ref,providerModelId:'fictional-local-model',providerRevision:null,reproducibility:'provider_unversioned',capabilities:['text'],contextTokens:100000,price:{currency:'USD',inputPerMillion:'1',outputPerMillion:'2',observedAt:'2026-10-30T12:00:00Z'},allowed:true},{'idempotency-key':'logic-model'},carol);
  assert.equal(model.statusCode,201,model.body);
  const policy=await send('POST','/v1/routing-policies',{id:'default',mode:'rules',allowedModels:[model.json().ref],regions:['local'],retention:'none',externalContextAllowed:true,budgetUsd:'1',rules:{pinnedByMode:{ask:'tess-llm'}}},{'idempotency-key':'logic-policy'},carol);
  assert.equal(policy.statusCode,201,policy.body);
  const document=await send('POST','/v1/tess-documents',{id:'logic-doc',title:'Acervo fictício',text:'Acervo fictício: a cessão de imagens exige análise e aprovação humana.',classification:'internal'},{'idempotency-key':'logic-document'});
  assert.equal(document.statusCode,201,document.body);
  const index=await send('POST','/v1/semantic-indexes',{name:'Acervo fictício',sources:[{kind:'document',documentId:'logic-doc'}]},{'idempotency-key':'logic-index'});
  assert.equal(index.statusCode,202,index.body);
  const identity:ResolvedIdentity={principal:{tenantId:A,workspaceId:WS1,subjectId:'ana',subjectKind:'human',groups:['analysts'],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}};
  const vector=Array.from({length:384},(_,i)=>i===0?1:0),policyOptions={versionKey:w.cursorKey};
  const worker={db:w.app,tenantId:A,subject:'logic-test-worker',identityFor:async()=>identity,
   source:createSemanticSource({policy:policyOptions,ontology:w.ontology,cursorKey:w.cursorKey}),policy:policyOptions,cursorKey:w.cursorKey,modelDigest:SEMANTIC_MODEL_DIGEST,
   embedder:{async embed(input:{texts:string[];modelDigest:string}){return {vectors:input.texts.map(()=>vector),modelDigest:input.modelDigest,truncated:input.texts.map(()=>false)};}}};
  assert.equal(await processSemanticWork(worker),true);
  const definition={name:'Resumo de cessão (exemplo)',inputs:[{id:'question',name:'Question',kind:'text',required:true}],blocks:[{id:'documents',kind:'semantic-search',indexIds:[index.json().ref],query:'{{question}}',maxChunks:3},{id:'summary',kind:'llm',instruction:'Summarize these authorized excerpts for human review: {{documents}}'}],output:{blockId:'summary'}};
  const created=await send('POST','/v1/logic-functions',definition,{'idempotency-key':'logic-create'});
  assert.equal(created.statusCode,201,created.body);const fn=created.json(),id=fn.ref.id;
  const bad=await send('PUT',`/v1/logic-functions/${id}`,definition,{'idempotency-key':'logic-cas-bad','if-match':'"99"'});
  assert.equal(bad.statusCode,409,bad.body);
  const published=await send('POST',`/v1/logic-functions/${id}/versions`,{}, {'idempotency-key':'logic-publish','if-match':'"1"'});
  assert.equal(published.statusCode,201,published.body);
  const input={expectedRevision:1,version:'v1',inputs:{question:{text:'cessão de imagem'}}};
  pumping=(async()=>{const end=Date.now()+30000;while(!stop&&Date.now()<end){await processSemanticWork(worker);await delay(20);}})();
  const executed=await send('POST',`/v1/logic-functions/${id}/runs`,input,{'idempotency-key':'logic-run','if-match':'"1"'});
  assert.equal(executed.statusCode,200,executed.body);const run=executed.json();
  assert.equal(run.state,'succeeded',executed.body);assert.match(run.output,/Resumo fictício/);
  assert.equal(run.debug.inputTokens,12);assert.equal(run.debug.outputTokens,8);
  assert.equal(run.debug.blocks.length,2);assert.equal(run.proposalReady,false);
  assert.equal(local.observed.calls,1);
  const replay=await send('POST',`/v1/logic-functions/${id}/runs`,input,{'idempotency-key':'logic-run','if-match':'"1"'});
  assert.equal(replay.statusCode,200,replay.body);assert.equal(replay.json().ref.id,run.ref.id);assert.equal(local.observed.calls,1,'replay does not call the provider again');
  const history=await send('GET',`/v1/logic-functions/${id}/runs`);
  assert.equal(history.statusCode,200,history.body);assert.equal(history.json().items.length,1);assert.equal(history.json().items[0].output,undefined);assert.equal(history.json().items[0].debug,undefined);
  const versions=await send('GET',`/v1/logic-functions/${id}/versions`);assert.equal(versions.statusCode,200,versions.body);assert.equal(versions.json().items.length,1);
  const foreign=await send('GET',`/v1/logic-functions/${id}`,undefined,{},bob);assert.equal(foreign.statusCode,404,foreign.body);
  const modelId=run.modelInvocation?.id;assert(modelId,'receipt reference to model invocation');
  const raw=await send('GET',`/v1/model-invocations/${modelId}`);assert.equal(raw.statusCode,200,raw.body);
  const otherRaw=await send('GET',`/v1/model-invocations/${modelId}`,undefined,{},bob);assert.equal(otherRaw.statusCode,404,otherRaw.body);
  await w.app.withTenant(A,s=>publishPolicy(s,context,{policyId:'logic-unrelated',workspaceId:WS1,subject:{kind:'human',id:'bob'},resource:{kind:'file',id:'unrelated'},operations:['read']}));
  const unchanged=await send('GET',`/v1/logic-runs/${run.ref.id}`);assert.equal(unchanged.statusCode,200,unchanged.body);
  const unchangedRaw=await send('GET',`/v1/model-invocations/${modelId}`);assert.equal(unchangedRaw.statusCode,200,unchangedRaw.body);
  await w.app.withTenant(A,s=>publishPolicy(s,context,{policyId:'logic-document',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'knowledge-chunk',id:'logic-doc'},operations:['create']}));
  const hidden=await send('GET',`/v1/logic-runs/${run.ref.id}`);assert.equal(hidden.statusCode,404,hidden.body);assert(!hidden.body.includes('Resumo fictício'));
  const hiddenRaw=await send('GET',`/v1/model-invocations/${modelId}`);assert.equal(hiddenRaw.statusCode,404,hiddenRaw.body);assert(!hiddenRaw.body.includes('Resumo fictício'));
  const hiddenReplay=await send('POST',`/v1/logic-functions/${id}/runs`,input,{'idempotency-key':'logic-run','if-match':'"1"'});
  assert.equal(hiddenReplay.statusCode,404,hiddenReplay.body);assert.equal(local.observed.calls,1);
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT count(*)::int AS n FROM acoes.proposals WHERE tenant_id=$1',[A]))).rows[0]?.n,0,'Logic Run does not create or apply proposals implicitly');
 }finally{stop=true;try{if(pumping)await pumping;}finally{try{await api.close();}finally{try{await w.close();}finally{await local.close();}}}}
});
