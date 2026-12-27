// ADR-27: Tess Auto routing. Two models (fast and strong) behind the same synthetic destination; `default` policy in automatic mode.
// Proof: a model by step, motive and summary on receipt, rise level, effort, choice of person and reservation.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createModelRouter,createLlamaTransport } from '@datacube/ai-router';
import type { WithScope,ModelRouter } from '@datacube/ai-router';
import { canary,chatReply,reply,labEgress } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import { unwrap } from '@datacube/catalog';
import { isValid } from '@datacube/contracts-ts';
import type { Conversation,ResourceRef,TessAgentSpec } from '@datacube/contracts-ts';
import { createTessService } from '../../src/index.ts';
import type { TessService } from '../../src/index.ts';
import { A,WS,buildWorld,modeler,asTess,ctx,readRef } from '../../../../actions/test/pg/world.ts';
import type { World } from '../../../../actions/test/pg/world.ts';
import { startWorkers } from './workers.ts';
import type { Workers } from './workers.ts';

let w:World,tess:TessService,router:ModelRouter,destination:Canary,workers:Workers;
/** The destination is by model (`p.model` is providerModelId); `seen` guard the order of calls. */
let respond:(model:string,payload:Record<string,unknown>)=>unknown=()=>({answer:'Sem fontes',citations:[]});
const seen:string[]=[];
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const ana=()=>asTess('ana');
const ref=(kind:string,id:string,version='r1'):ResourceRef=>({tenantId:A,workspaceId:WS,kind,id,version});
const auth=(who=ana()):WithScope=>fn=>w.app.withTenant(who.principal.tenantId,session=>fn({session,identity:who}),{subject:who.principal.subjectId});
const budget={cpuMillis:1000,memoryBytes:1000000,timeoutSeconds:30,inputBytes:400000,outputBytes:32000,egressHosts:['127.0.0.1'],maxCalls:8};
const context=(p:Record<string,unknown>)=>{const messages=p.messages as Array<{content:string}>;const text=messages.at(-1)!.content;return JSON.parse(text.slice(text.indexOf('['),text.lastIndexOf(']')+1)) as Array<{source:{citationId:string}}>;};
const answer=(p:Record<string,unknown>)=>({answer:'Resposta com fontes autorizadas',citations:context(p).map(e=>e.source.citationId)});
async function agent(extra:Partial<TessAgentSpec>={}){
  const spec:TessAgentSpec={id:randomUUID().replace(/[0-9]/g,'n'),instructions:'Explique em português e cite a revisão.',modelPolicy:'default',tools:[{name:'object',maxCalls:2}],maxSteps:6,maxOutputTokens:512,classification:'restricted',policyDocuments:[],memoryExtraction:false,...extra};
  await tess.registerAgent(auth(modeler()),spec,randomUUID(),undefined,ctx);
  return spec;
}
const conversation=(spec:TessAgentSpec)=>tess.createConversation(auth(),{agent:ref('agent',spec.id)},randomUUID(),ctx);
const enqueue=(spec:TessAgentSpec,c:Conversation,extra:Record<string,unknown>={},key=randomUUID())=>tess.enqueue(auth(),spec.id,{mode:'ask',conversation:c.ref,prompt:'Bom dia, o que você faz?',sources:[],budget,...extra},key,c.revision,ctx);
const row=async(id:string)=>(await w.testDb.admin.query('SELECT state FROM tess.agent_invocations WHERE invocation_id=$1',[id])).rows[0];
async function until(id:string,ms=15000){const end=Date.now()+ms;for(;;){const r=await row(id);if(r&&r.state==='succeeded'){for(;(await tess.getInvocation(auth(),id,ctx)).state!=='succeeded';)await sleep(20);return;}if(r&&r.state==='failed'){const e=(await w.testDb.admin.query('SELECT error FROM tess.agent_invocations WHERE invocation_id=$1',[id])).rows[0];throw new Error('falhou: '+JSON.stringify(e.error)+' policies '+JSON.stringify((await w.testDb.admin.query('SELECT version,mode FROM tess.routing_policies')).rows));}if(Date.now()>end)throw new Error(`Invocation stayed in ${r?.state}`);await sleep(20);}}
async function failedState(receipt:{ref:{id:string}}){const end=Date.now()+15000;for(;;){const r=await row(receipt.ref.id);if(r&&r.state!=='queued'&&r.state!=='running')return r.state as string;if(Date.now()>end)throw new Error('not finished');await sleep(20);}}
async function ask(prompt:string,extra:Record<string,unknown>={},spec?:TessAgentSpec,c?:Conversation){
  const a=spec??await agent(),conv=c??await conversation(a);seen.length=0;
  const receipt=await enqueue(a,conv,{prompt,...extra});await until(receipt.ref.id);
  const done=await tess.getInvocation(auth(),receipt.ref.id,ctx);if(!done.result)throw new Error('no result');
  return {a,conv,done,result:done.result,routing:done.result.routing!};
}
const policyBody=(extra:Record<string,unknown>={},rules:Record<string,unknown>={})=>({id:'default',mode:'automatic',allowedModels:[ref('model','fast','v1'),ref('model','strong','v1')].map(r=>({...r,version:'v1'})),regions:['lab'],retention:'none',externalContextAllowed:false,budgetUsd:'1',allowedDeciders:[],decider:null,
  rules:{pinnedByMode:{},modelTiers:{fast:'fast',strong:'strong'},costTier:'balanced',fallbackOrder:['strong','fast'],allowPersonModelChoice:false,...rules},...extra});
let policyVersion=1;
async function setPolicy(extra:Record<string,unknown>={},rules:Record<string,unknown>={}){
  const current=unwrap(await w.run(A,s=>router.getRoutingPolicy(s,modeler(),'default',ctx)));
  unwrap(await w.run(A,s=>router.reviseRoutingPolicy(s,modeler(),'default',policyBody(extra,rules) as never,policyVersion,randomUUID(),ctx)));
  policyVersion=Number(current.ref.version.replace('v',''))+1;
}
before(async()=>{
  w=await buildWorld();await w.seed(A);await w.register(A);
  for(const subject of ['ana','modeler'])await w.run(A,s=>s.query("INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts,tess_approval_mode) VALUES($1,$2,$3,'system','en','UTC','locale','{}','auto')",[A,WS,subject]));
  destination=await canary(async(p,res)=>{const model=String(p.model);seen.push(model);const output=respond(model,p);if(output&&typeof output==='object'&&'status' in output){reply(res,{error:'sintético'},(output as {status:number}).status);return;}reply(res,chatReply(typeof output==='string'?output:JSON.stringify(output),{prompt_tokens:1000,completion_tokens:500}));});
  router=createModelRouter({policy:{versionKey:w.policyKey},db:w.app,transports:{local:createLlamaTransport({egress:labEgress([destination.port])})}});
  tess=createTessService({policy:{versionKey:w.policyKey},router,catalog:w.catalog,ontology:w.ontology,actions:w.actions});
  workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});
  for(const subject of [{kind:'human' as const,id:'modeler'},{kind:'human' as const,id:'ana'},{kind:'service' as const,id:'svc-tess'}])
    for(const kind of ['agent','conversation','tool','model','model-invocation','agent-invocation','provider','routing-policy','memory'])await w.rule(A,{policyId:`${subject.id}-${kind}`,subject,resource:{kind},operations:['create','write','read','invoke']});
  await w.run(A,async s=>{
    const p=unwrap(await router.createProvider(s,modeler(),{id:'local',kind:'local',endpoint:destination.endpoint,regions:['lab'],retention:'none',allowed:true},'provider',ctx));
    const model=async(id:string,providerModelId:string,price:string)=>unwrap(await router.createModel(s,modeler(),{id,provider:p.ref,providerModelId,providerRevision:'fixed',reproducibility:'pinned',capabilities:['text'],contextTokens:200000,price:{currency:'USD',inputPerMillion:price,outputPerMillion:price,observedAt:'2026-11-02T00:00:00Z'},allowed:true},id,ctx));
    const fast=await model('fast','haiku-sintetico','1'),strong=await model('strong','sonnet-sintetico','3');
    unwrap(await router.createRoutingPolicy(s,modeler(),{...policyBody(),allowedModels:[fast.ref,strong.ref]} as never,'policy',ctx));
  });
});
after(async()=>{await workers?.stop();await destination?.close();await w?.close();});

test('one model per step: conversation goes to fast, SQL complex to strong; receipt brings model and reason per step and the summary with the cost',async()=>{
  respond=(_m,p)=>answer(p);
  const chat=await ask('Bom dia, o que você faz?');
  assert.ok(isValid('TessInvocation',chat.result));
  assert.deepEqual(seen,['haiku-sintetico']);
  assert.equal(chat.routing.steps.length,1);
  assert.deepEqual(chat.routing.steps[0]!.trace,{routing:'auto',taskType:'chat',tier:'fast',costTier:'balanced'});
  assert.equal(chat.routing.steps[0]!.stage,'question');
  assert.equal(chat.routing.steps[0]!.model,'fast');assert.equal(chat.routing.steps[0]!.providerModel,'haiku-sintetico');
  // 1000 + 500 input to US$ 1 per million each: 0.0015.
  assert.deepEqual(chat.routing.summary,{steps:1,costUsd:'0.0015',models:[{model:'fast',providerModel:'haiku-sintetico',steps:1,costUsd:'0.0015'}]});
  // Complex SQL (Join and Cohort words): strong, and the next step (after tool) continues in strong.
  const object=await readRef(w,ana(),'delivery:ENT-01'),resource={...object.resource,version:`r${object.revision}`};
  let n=0;respond=(_m,p)=>++n===1?{toolCalls:[{name:'object',arguments:{resource},title:'Ler entrega'}]}:answer(p);
  const hard=await ask('Compare a retenção por coorte com um join entre pedidos e clientes');
  assert.deepEqual(seen,['sonnet-sintetico','sonnet-sintetico']);
  assert.deepEqual(hard.routing.steps.map(s=>[s.index,s.stage,s.model,s.trace.taskType]),[[1,'question','strong','sql_complex'],[2,'sql','strong','sql_complex']]);
  assert.equal(hard.routing.summary.steps,2);
  assert.deepEqual(hard.routing.summary.models,[{model:'strong',providerModel:'sonnet-sintetico',steps:2,costUsd:'0.009'}]);
  assert.equal(hard.routing.summary.costUsd,'0.009');
  assert.equal(hard.result.modelInvocations.length,2);
});

test('stability: Simple conversation with tool stays in the same fast model in all steps',async()=>{
  const object=await readRef(w,ana(),'delivery:ENT-01'),resource={...object.resource,version:`r${object.revision}`};
  // Simple question -> tool -> final answer: the preferred level does not change, so neither does the model.
  let n=0;respond=(_m,p)=>++n===1?{toolCalls:[{name:'object',arguments:{resource}}]}:answer(p);
  const calm=await ask('Explique a entrega ENT-01');
  assert.deepEqual(seen,['haiku-sintetico','haiku-sintetico']);
  assert.deepEqual(calm.routing.steps.map(s=>s.model),['fast','fast']);
});

test('level up: output out of format in a fast step resets only this step once with strong',async()=>{
  respond=(model,p)=>model==='haiku-sintetico'?'Desculpe, vou responder em prosa e não em JSON.':answer(p);
  const out=await ask('Bom dia, tudo bem?');
  assert.deepEqual(seen,['haiku-sintetico','sonnet-sintetico']);
  assert.deepEqual(out.routing.steps.map(s=>[s.model,s.trace.escalated===true]),[['fast',false],['strong',true]]);
  assert.equal(out.routing.steps[1]!.trace.tier,'strong');
  assert.equal(out.routing.summary.models.length,2);
  // The cost is from who answered: 0.0015 of fast + 0.0045 of strong.
  assert.equal(out.routing.summary.costUsd,'0.006');
});

test('effort: low stays in the fast even in complex SQL; high goes to strong even in conversation',async()=>{
  respond=(_m,p)=>answer(p);
  await ask('Compare a retenção por coorte com um join entre pedidos e clientes',{effort:'low'});
  assert.deepEqual(seen,['haiku-sintetico']);
  const high=await ask('Bom dia, o que você faz?',{effort:'high'});
  assert.deepEqual(seen,['sonnet-sintetico']);
  assert.equal(high.routing.steps[0]!.trace.costTier,'high');
});

test('person choice: only with allowPersonModelChoice and model allowed; if not 403',async()=>{
  respond=(_m,p)=>answer(p);
  const a=await agent(),c=await conversation(a);
  seen.length=0;
  // The refusal comes in execution (politics read there): the receipt ends flawed, without calling model.
  assert.equal(await failedState(await enqueue(a,c,{model:'strong'})),'failed');
  assert.equal(seen.filter(m=>m==='sonnet-sintetico').length,0);
  await setPolicy({}, {allowPersonModelChoice:true});
  const chosen=await ask('Bom dia, o que você faz?',{model:'strong'});
  assert.deepEqual(seen,['sonnet-sintetico']);
  assert.equal(chosen.routing.steps[0]!.model,'strong');
  assert.equal(await failedState(await enqueue(a,await conversation(a),{model:'inexistente'})),'failed');
});

test('reserve always connected: the strong out of the air goes to fast and the charge is from those who responded',async()=>{
  await setPolicy({}, {allowPersonModelChoice:false});
  respond=(_m,p)=>answer(p);
  // Request that prefers strong; fate falls (500) to him and responds to the other.
  const original=respond;
  respond=(model,p)=>model==='sonnet-sintetico'?{status:503}:original(model,p);
  const out=await ask('Compare a retenção por coorte com um join entre pedidos e clientes');
  assert.equal(out.routing.steps.at(-1)!.model,'fast');
  assert.equal(out.routing.steps.at(-1)!.trace.fallbackFrom,'strong');
});
