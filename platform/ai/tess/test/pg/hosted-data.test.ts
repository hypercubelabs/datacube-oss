// DAT-196: admin blocks company data from going to the cloud template. Hosted provider with canary transport that counts calls.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createModelRouter,createLlamaTransport,createCloudTransport } from '@datacube/ai-router';
import type { WithScope,ModelRouter } from '@datacube/ai-router';
import { canary,chatReply,reply,labEgress } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import { createMemoryService } from '@datacube/ai-memory';
import { unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { Conversation,ResourceRef,TessAgentSpec } from '@datacube/contracts-ts';
import { createIdentityService,grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { buildApp } from '@datacube/api';
import tessModule from '../../../../api/src/modules/tess.ts';
import { createTessService } from '../../src/index.ts';
import { startWorkers } from './workers.ts';
import type { Workers } from './workers.ts';
import type { TessService } from '../../src/index.ts';
import { A,WS,buildWorld,modeler,human,asTess,ctx,readRef } from '../../../../actions/test/pg/world.ts';
import type { World } from '../../../../actions/test/pg/world.ts';
let workers:Workers;
let w:World,tess:TessService,router:ModelRouter,destination:Canary,datasetRef:ResourceRef;
let respond:(payload:Record<string,unknown>)=>unknown=()=>({answer:'Sem fontes',citations:[]});
const ana=()=>asTess('ana');
const ref=(kind:string,id:string,version='r1'):ResourceRef=>({tenantId:A,workspaceId:WS,kind,id,version});
const auth=(who=ana()):WithScope=>fn=>w.app.withTenant(who.principal.tenantId,session=>fn({session,identity:who}),{subject:who.principal.subjectId});
const budget={cpuMillis:1000,memoryBytes:1000000,timeoutSeconds:30,inputBytes:400000,outputBytes:32000,egressHosts:['127.0.0.1'],maxCalls:8};
const context=(p:Record<string,unknown>)=>{const messages=p.messages as Array<{content:string}>;const text=messages.at(-1)!.content;return JSON.parse(text.slice(text.indexOf('['),text.lastIndexOf(']')+1)) as Array<{source:{citationId:string}}>;};
const answer=(p:Record<string,unknown>)=>({answer:'Resposta com fontes autorizadas',citations:context(p).map(e=>e.source.citationId)});
async function agent(){
  const spec:TessAgentSpec={id:randomUUID().replace(/[0-9]/g,'n'),instructions:'Explique em português e cite a revisão.',modelPolicy:'default',tools:[{name:'object',maxCalls:2},{name:'propose_action',maxCalls:1}],maxSteps:4,maxOutputTokens:512,classification:'internal',policyDocuments:[],memoryExtraction:false};
  await tess.registerAgent(auth(modeler()),spec,randomUUID(),undefined,ctx);return spec;
}
const invoke=async(extra:Record<string,unknown>={},who=ana())=>{
  const spec=await agent(),c:Conversation=await tess.createConversation(auth(who),{agent:ref('agent',spec.id)},randomUUID(),ctx);
  return tess.invoke(auth(who),spec.id,{mode:'ask',conversation:c.ref,prompt:'Explique atendimento',sources:[],budget,...extra},randomUUID(),c.revision,ctx);
};
const refuses=(promise:Promise<unknown>,code?:string)=>assert.rejects(promise,(e:unknown)=>e instanceof Refusal&&(!code||e.code===code));
const calls=()=>destination.observed.calls;
// Saves the policy directly to the test database (the HTTP route has its own test below).
const setPolicy=async(blocked:unknown[],allow=true)=>{
  await w.testDb.admin.query('DELETE FROM tess.hosted_data_policies');
  if(blocked.length||!allow)await w.testDb.admin.query("INSERT INTO tess.hosted_data_policies (tenant_id, workspace_id, version, allow_hosted_data, blocked, created_by) VALUES ($1,$2,1,$3,$4::jsonb,'adm')",[A,WS,allow,JSON.stringify(blocked)]);
};
const objectSource=async()=>ref('object','delivery:ENT-01',`r${(await readRef(w,ana(),'delivery:ENT-01')).revision}`);
before(async()=>{
  w=await buildWorld();await w.seed(A);await w.register(A);
  datasetRef=(await readRef(w,modeler(),'delivery:ENT-01')).sourceSnapshot.resource;
  destination=await canary(async(p,res)=>{reply(res,chatReply(JSON.stringify(respond(p))));});
  const egress=labEgress([destination.port]);
  router=createModelRouter({policy:{versionKey:w.policyKey},db:w.app,transports:{hosted:createCloudTransport({egress}),local:createLlamaTransport({egress})}});
  tess=createTessService({policy:{versionKey:w.policyKey},router,catalog:w.catalog,ontology:w.ontology,actions:w.actions});
  workers=startWorkers(tess,w.app,A);
  for(const subject of [{kind:'human' as const,id:'modeler'},{kind:'human' as const,id:'ana'},{kind:'service' as const,id:'svc-tess'}]){
    for(const kind of ['agent','conversation','tool','model','model-invocation','agent-invocation','provider','routing-policy','memory'])await w.rule(A,{policyId:`${subject.id}-${kind}`,subject,resource:{kind},operations:['create','write','read','invoke']});
    await w.rule(A,{policyId:`${subject.id}-dataset`,subject,resource:{kind:'dataset',id:datasetRef.id},operations:['read'],allowedColumns:['deliveryId','orderId']});
  }
  await w.run(A,async s=>{
    const p=unwrap(await router.createProvider(s,modeler(),{id:'cloud',kind:'hosted',endpoint:destination.endpoint,regions:['lab'],retention:'none',allowed:true},'provider',ctx));
    const m=unwrap(await router.createModel(s,modeler(),{id:'model',provider:p.ref,providerModelId:'synthetic-test',providerRevision:null,reproducibility:'provider_unversioned',capabilities:['text'],contextTokens:200000,price:{currency:'USD',inputPerMillion:'0',outputPerMillion:'0',observedAt:'2026-10-23T00:00:00Z'},allowed:true},'model',ctx));
    unwrap(await router.createRoutingPolicy(s,modeler(),{id:'default',mode:'rules',allowedModels:[m.ref],regions:['lab'],retention:'none',externalContextAllowed:true,budgetUsd:'0',rules:{pinnedByMode:{ask:'model',explain:'model',act:'model'}}},'policy',ctx));
  });
});
after(async()=>{await workers?.stop();await destination?.close();await w?.close();});
test('1. without recorded policy, the question about an object reaches the hosted provider and answers',async()=>{
  await setPolicy([]);respond=answer;const before=calls();
  const r=await invoke({sources:[await objectSource()]});
  assert(r.sources.length>0);assert(calls()>before,'the hosted provider received the call');
});
test('2. Type of object blocked: the router refuses (403) without calling the provider',async()=>{
  await setPolicy([{kind:'object-type',id:'delivery'}]);respond=answer;const before=calls();
  await assert.rejects(invoke({sources:[await objectSource()]}),(e:unknown)=>e instanceof Refusal&&e.status===403);
  assert.equal(calls(),before);
});
test('2b. General key turned off: object refused without calling the provider and dataset with the classification itself (as before); connected without locking, arrives',async()=>{
  respond=answer;await setPolicy([{kind:'dataset',id:datasetRef.id}],false);let before=calls();
  await assert.rejects(invoke({sources:[await objectSource()]}),(e:unknown)=>e instanceof Refusal&&e.status===403);assert.equal(calls(),before);
  // Off, the lock list is not valid: the 'internal' dataset follows the rule of before DAT-196 and reaches the provider.
  await invoke({sources:[datasetRef]});assert(calls()>before);
  await setPolicy([],true);before=calls();await invoke({sources:[await objectSource()]});assert(calls()>before);
});
test('3. who does not have permission in the object continues without seeing, even with everything allowed',async()=>{
  await setPolicy([]);respond=answer;const before=calls();
  const privateOrder=await readRef(w,modeler(),'order:PED-1001');
  await refuses(invoke({sources:[{...privateOrder.resource,version:`r${privateOrder.revision}`}]}),'not_found');
  assert.equal(calls(),before);
});
test('5a. locked memory turns restricted; released reaches the provider',async()=>{
  const memory=createMemoryService({policy:{versionKey:w.policyKey},ontology:w.ontology,catalog:w.catalog});
  const m=unwrap(await w.run(A,s=>memory.remember(s,human('ana',A,['planners']),{scope:'personal',binding:null,text:'Prefiro respostas em tabela',reason:'Preferência informada',kind:'preference',sources:[ref('workspace',WS)],explicitRequest:true},'memory-hd',ctx)));
  try{
    respond=answer;await setPolicy([]);let before=calls();
    const ok=await invoke();assert(ok.sources.some(s=>s.resource.id===m.ref.id));assert(calls()>before);
    await setPolicy([{kind:'memory'}]);before=calls();
    await assert.rejects(invoke(),(e:unknown)=>e instanceof Refusal&&e.status===403);assert.equal(calls(),before);
  }finally{unwrap(await w.run(A,s=>memory.forget(s,human('ana',A,['planners']),m.ref.id,{resources:[m.ref],reason:'user_request'},1,'forget-hd',ctx)));}
});
test('5b. Dataset locked turns restricted; released reaches the provider',async()=>{
  respond=answer;await setPolicy([]);let before=calls();
  const ok=await invoke({sources:[datasetRef]});assert(ok.sources.length>0);assert(calls()>before);
  await setPolicy([{kind:'dataset',id:datasetRef.id}]);before=calls();
  await assert.rejects(invoke({sources:[datasetRef]}),(e:unknown)=>e instanceof Refusal&&e.status===403);assert.equal(calls(),before);
});
test('4. HTTP: Only admin; If-Match wrong gives 409; PUT audits who, operation and antes/depois',async()=>{
  await setPolicy([]);
  const idp=await TestIdp.start(),identity=createIdentityService({config:idp.config()}),errors:unknown[]=[];
  const api=buildApp({modules:[tessModule],context:{readiness:[],db:w.app,models:router,tess,security:{identity,policy:{versionKey:w.policyKey},search:createSearchService({cursorKey:w.policyKey,policyVersionKey:w.policyKey}),catalog:w.catalog}},onError:e=>errors.push(e)});
  for(const [id,groups] of [['adm',['admin']],['ana',[]]] as const)await w.run(A,s=>grantMembership(s,{actor:modeler().principal,requestId:'hd-http'},{workspaceId:WS,subjectId:id,subjectKind:'human',groups:[...groups]}));
  const call=async(method:'GET'|'PUT',who:string,body?:unknown,ifMatch?:string)=>api.inject({method,url:'/v1/tess/hosted-data-policy',headers:{authorization:`Bearer ${await idp.token({sub:who,tenant:A,workspace:WS})}`,'idempotency-key':randomUUID(),...(ifMatch?{'if-match':ifMatch}:{})},...(body===undefined?{}:{payload:body as object})});
  try{
    const empty=await call('GET','adm');assert.equal(empty.statusCode,200,empty.body);assert.deepEqual(empty.json(),{version:0,allowHostedData:true,blocked:[],updatedBy:null,updatedAt:null});
    const denied=await call('PUT','ana',{allowHostedData:true,blocked:[{kind:'memory'}]},'"0"');assert.equal(denied.statusCode,403);assert.equal((await call('GET','ana')).statusCode,403);
    const wrong=await call('PUT','adm',{allowHostedData:true,blocked:[{kind:'memory'}]},'"3"');assert.equal(wrong.statusCode,409);assert.equal(wrong.json().code,'revision_conflict');
    for(const bad of [{blocked:[]},{allowHostedData:'sim',blocked:[]},...[[{kind:'column',id:'x'}],[{kind:'object-type'}],[{kind:'memory',id:'x'}],[{kind:'memory'},{kind:'memory'}],Array.from({length:201},(_,n)=>({kind:'dataset',id:`d${n}`})),[{kind:'dataset',id:'x'.repeat(257)}]].map(blocked=>({allowHostedData:true,blocked}))]){
      const r=await call('PUT','adm',bad,'"0"');assert.equal(r.statusCode,400,JSON.stringify(bad).slice(0,80));assert.equal(r.json().code,'invalid_schema');
    }
    const ok=await call('PUT','adm',{allowHostedData:false,blocked:[{kind:'object-type',id:'delivery'},{kind:'memory'}]},'"0"');assert.equal(ok.statusCode,200,ok.body);
    const saved=ok.json();assert.equal(saved.version,1);assert.equal(saved.allowHostedData,false);assert.equal(saved.updatedBy,'adm');assert.deepEqual(saved.blocked,[{kind:'object-type',id:'delivery'},{kind:'memory'}]);
    assert.deepEqual((await call('GET','adm')).json(),saved);
    const audit=await w.testDb.admin.query("SELECT subject_id, decision FROM fundacao.audit WHERE operation='tess.hosted-data-policy.write' ORDER BY decision");
    assert(audit.rows.some(r=>r.subject_id==='adm'&&r.decision==='allowed'),'PUT auditado');assert(audit.rows.some(r=>r.subject_id==='ana'&&r.decision==='denied'),'not admin audited as denied');
    assert.deepEqual(errors,[]);
  }finally{await api.close();await idp.stop();await setPolicy([]);}
});
