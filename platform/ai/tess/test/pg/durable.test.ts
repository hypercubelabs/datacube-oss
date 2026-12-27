// DAT-173 T1: durable core of Tess. Queue, leaase with fencing, resume, truth cancellation, events, forgetfulness and route 202 / Prefer: wait.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createModelRouter,createLlamaTransport } from '@datacube/ai-router';
import type { WithScope,ModelRouter } from '@datacube/ai-router';
import { canary,chatReply,reply,labEgress } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import { Denied, unwrap } from '@datacube/catalog';
import { isValid,Refusal } from '@datacube/contracts-ts';
import type { Conversation,ResourceRef,TessAgentSpec } from '@datacube/contracts-ts';
import { createIdentityService,grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { buildApp } from '@datacube/api';
import tessModule from '../../../../api/src/modules/tess.ts';
import { createTessService,InjectedCrash,emitInvocationEvent } from '../../src/index.ts';
import type { TessService } from '../../src/index.ts';
import { A,WS,buildWorld,modeler,human,asTess,ctx,readRef } from '../../../../actions/test/pg/world.ts';
import type { World } from '../../../../actions/test/pg/world.ts';
import { startWorkers,testIdentity } from './workers.ts';
import type { Workers } from './workers.ts';

let w:World,tess:TessService,router:ModelRouter,destination:Canary,workers:Workers;
let respond:(payload:Record<string,unknown>)=>unknown=()=>({answer:'Sem fontes',citations:[]});
let onModel:((res:import('node:http').ServerResponse)=>Promise<void>)|undefined;
let crashAt:string|undefined;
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
const enqueue=(spec:TessAgentSpec,c:Conversation,extra:Record<string,unknown>={},key=randomUUID())=>tess.enqueue(auth(),spec.id,{mode:'ask',conversation:c.ref,prompt:'Explique atendimento',sources:[],budget,...extra},key,c.revision,ctx);
const row=async(id:string)=>(await w.testDb.admin.query('SELECT state,attempt,version,error,checkpoint,lease_owner FROM tess.agent_invocations WHERE invocation_id=$1',[id])).rows[0];
const events=async(id:string)=>(await w.testDb.admin.query('SELECT seq::int AS seq,kind,attempt,payload FROM tess.invocation_events WHERE invocation_id=$1 ORDER BY seq',[id])).rows as Array<{seq:number;kind:string;attempt:number;payload:Record<string,unknown>}>;
async function until(id:string,states:string[],ms=15000){const end=Date.now()+ms;for(;;){const r=await row(id);if(r&&states.includes(r.state))return r.state as string;if(Date.now()>end)throw new Error(`Invocation stayed in ${r?.state}`);await sleep(20);}}
before(async()=>{
  w=await buildWorld();await w.seed(A);await w.register(A);
  for(const subject of ['ana','modeler'])await w.run(A,s=>s.query("INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts,tess_approval_mode) VALUES($1,$2,$3,'system','en','UTC','locale','{}','auto')",[A,WS,subject]));
  destination=await canary(async(p,res)=>{await onModel?.(res);const output=respond(p);reply(res,chatReply(typeof output==='string'?output:JSON.stringify(output)));});
  router=createModelRouter({policy:{versionKey:w.policyKey},db:w.app,transports:{local:createLlamaTransport({egress:labEgress([destination.port])})}});
  tess=createTessService({policy:{versionKey:w.policyKey},router,catalog:w.catalog,ontology:w.ontology,actions:w.actions,faults:point=>{if(crashAt===point){crashAt=undefined;throw new InjectedCrash(point);}}});
  workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});
  for(const subject of [{kind:'human' as const,id:'modeler'},{kind:'human' as const,id:'ana'},{kind:'service' as const,id:'svc-tess'}])
    for(const kind of ['agent','conversation','tool','model','model-invocation','agent-invocation','provider','routing-policy','memory'])await w.rule(A,{policyId:`${subject.id}-${kind}`,subject,resource:{kind},operations:['create','write','read','invoke']});
  for(const subject of [{kind:'human' as const,id:'modeler'},{kind:'human' as const,id:'ana'},{kind:'service' as const,id:'svc-tess'}])await w.rule(A,{policyId:`${subject.id}-docs`,subject,resource:{kind:'knowledge-chunk'},operations:['create','write','read']});
  await w.run(A,async s=>{
    const p=unwrap(await router.createProvider(s,modeler(),{id:'local',kind:'local',endpoint:destination.endpoint,regions:['lab'],retention:'none',allowed:true},'provider',ctx));
    const m=unwrap(await router.createModel(s,modeler(),{id:'model',provider:p.ref,providerModelId:'synthetic-test',providerRevision:'fixed',reproducibility:'pinned',capabilities:['text'],contextTokens:200000,price:{currency:'USD',inputPerMillion:'0',outputPerMillion:'0',observedAt:'2026-10-23T00:00:00Z'},allowed:true},'model',ctx));
    unwrap(await router.createRoutingPolicy(s,modeler(),{id:'default',mode:'rules',allowedModels:[m.ref],regions:['lab'],retention:'none',externalContextAllowed:false,budgetUsd:'0',rules:{pinnedByMode:{ask:'model',explain:'model',act:'model'}}},'policy',ctx));
  });
});
after(async()=>{await workers?.stop();await destination?.close();await w?.close();});

test('fall after the model response: another worker resumes the defeated lease, attempt grows, a single response and events without gap',async()=>{
  const object=await readRef(w,ana(),'delivery:ENT-01'),a=await agent();
  for(const point of ['after_claim','after_model','after_save:model_completed','before_succeeded']){
    respond=answer;crashAt=point;const c=await conversation(a);
    const receipt=await enqueue(a,c,{sources:[{...object.resource,version:`r${object.revision}`}]});
    assert.ok(['queued','running'].includes(receipt.state));
    assert.equal(await until(receipt.ref.id,['succeeded']),'succeeded',point);
    const done=await tess.waitInvocation(auth(),receipt.ref.id,ctx,10000);
    assert.equal(done.result!.answer,'Resposta com fontes autorizadas',point);assert.ok(done.attempt>=2,`${point}: second attempt`);assert.equal(crashAt,undefined,`${point}: the fall happened`);
    const conv=await tess.getConversation(auth(),c.ref.id,ctx);assert.equal(conv.messages.length,2,point);
    const log=await events(receipt.ref.id);
    assert.deepEqual(log.map(e=>e.seq),log.map((_,n)=>n+1),`${point}: no gap and no repetition`);
    assert.equal(log.filter(e=>e.kind==='succeeded').length,1,point);assert.ok(log.some(e=>e.kind==='lease_expired'),point);
    assert.deepEqual(log.filter(e=>e.kind==='started').map(e=>e.attempt),[1,2],point);
  }
});

test('fencing: the worker A remains alive with the expired lease, the B claims; A records nothing and only the result of the B appears',async()=>{
  const a=await agent(),c=await conversation(a);let calls=0;
  respond=answer;await workers.stop();
  onModel=async()=>{if(++calls===1)await sleep(1500);};
  try{
    // A: short lease, without heartbeat (simulates hanging process that still performs).
    const receipt=await enqueue(a,c);
    const workerA=tess.work({db:w.app,tenantId:A,workerId:'A',leaseMs:300,heartbeatMs:3_600_000,identityFor:testIdentity});
    await until(receipt.ref.id,['running']);
    const first=await row(receipt.ref.id);assert.equal(first.attempt,1);assert.equal(first.lease_owner,'A');
    await sleep(450);
    const workerB=tess.work({db:w.app,tenantId:A,workerId:'B',leaseMs:5000,heartbeatMs:100,identityFor:testIdentity});
    await Promise.all([workerA,workerB]);
    const final=await row(receipt.ref.id);
    assert.equal(final.state,'succeeded');assert.equal(final.attempt,2,'attempt only grows');
    const log=await events(receipt.ref.id);
    assert.equal(log.filter(e=>e.kind==='succeeded').length,1);assert.equal(log.find(e=>e.kind==='succeeded')!.attempt,2);
    assert.ok(!log.some(e=>e.attempt===1&&['step_completed','model_completed','succeeded','failed'].includes(e.kind)),'A didn\'t record it after losing the lease');
    assert.equal((await tess.getConversation(auth(),c.ref.id,ctx)).messages.length,2);
  }finally{onModel=undefined;workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});}
});

test('Cancel in the middle: connection to provider is closed, the final state is cancelled and there are events cancel_requested and cancelled',async()=>{
  const a=await agent(),c=await conversation(a);let aborted=false,reached:()=>void=()=>{};const arrived=new Promise<void>(resolve=>{reached=resolve;});
  respond=answer;
  onModel=async res=>{reached();await new Promise<void>(resolve=>{res.on('close',()=>{aborted=true;resolve();});setTimeout(resolve,8000).unref();});};
  try{
    const receipt=await enqueue(a,c);
    await arrived;
    const cancelled=await tess.cancelInvocation(auth(),receipt.ref.id,undefined,randomUUID(),ctx);
    assert.ok(['cancel_requested','cancelled'].includes(cancelled.state));
    assert.equal(await until(receipt.ref.id,['cancelled'],5000),'cancelled');
    for(let n=0;n<100&&!aborted;n++)await sleep(20);
    assert.ok(aborted,'provider saw connection close');
    const kinds=(await events(receipt.ref.id)).map(e=>e.kind);
    assert.ok(kinds.includes('cancel_requested')&&kinds.at(-1)==='cancelled',kinds.join(','));
    assert.equal((await tess.getConversation(auth(),c.ref.id,ctx)).messages.length,0,'nothing recorded in conversation');
    // Re-cancell (another key) a terminal receipt is invalid transition; the conversation resumes accepting orders.
    await assert.rejects(tess.cancelInvocation(auth(),receipt.ref.id,undefined,randomUUID(),ctx),(e:unknown)=>e instanceof Refusal&&e.code==='invalid_transition');
  }finally{onModel=undefined;}
  const again=await enqueue(a,c);assert.equal(await until(again.ref.id,['succeeded']),'succeeded');
});

/** Holds the conversation as if recording the answer, waits for someone to stop at it and checks that the invocation remains free: order is always talk, then invocation. */
async function holdConversation(conversationId:string,invocationId:string,start:()=>Promise<unknown>):Promise<void>{
  const holder=await w.testDb.admin.connect();
  try{
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM tess.conversations WHERE conversation_id=$1 FOR UPDATE',[conversationId]);
    const {pid}=(await holder.query('SELECT pg_backend_pid() AS pid')).rows[0];
    const pending=start();pending.catch(()=>{});
    let waiting=false;
    for(let n=0;n<200&&!waiting;n++){await sleep(25);waiting=(await w.testDb.admin.query('SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',[pid])).rows.length>0;}
    assert.ok(waiting,'Someone waits for the conversation');
    // The heartbeat stops the invocation for a moment; whoever waits for the conversation with the invocation in hand breaks this time.
    await holder.query("SET LOCAL lock_timeout='1s'");
    await holder.query('SELECT 1 FROM tess.agent_invocations WHERE invocation_id=$1 FOR UPDATE',[invocationId]);
    await holder.query('COMMIT');
    await pending;
  }finally{await holder.query('ROLLBACK').catch(()=>{});holder.release();}
}

test('DAT-332 cancel while the conversation is being recorded waits the time, without holding the invocation',async()=>{
  const a=await agent(),c=await conversation(a);let reached:()=>void=()=>{};const arrived=new Promise<void>(resolve=>{reached=resolve;});
  respond=answer;
  onModel=async res=>{reached();await new Promise<void>(resolve=>{res.on('close',resolve);setTimeout(resolve,8000).unref();});};
  try{
    const receipt=await enqueue(a,c);await arrived;
    await holdConversation(c.ref.id,receipt.ref.id,()=>tess.cancelInvocation(auth(),receipt.ref.id,undefined,randomUUID(),ctx));
    assert.equal(await until(receipt.ref.id,['cancelled'],5000),'cancelled');
  }finally{onModel=undefined;}
});

test('DAT-332 answer that fails in the middle stops the conversation before invocation when closing the step',async()=>{
  const a=await agent(),object=await readRef(w,ana(),'delivery:ENT-01'),c=await conversation(a);
  let models=0,reached:()=>void=()=>{},go:()=>void=()=>{};const arrived=new Promise<void>(resolve=>{reached=resolve;}),released=new Promise<void>(resolve=>{go=resolve;});
  respond=()=>models===1?{toolCalls:[{name:'object',arguments:{resource:{...object.resource,version:`r${object.revision}`}}}]}:{toolCalls:[{name:'ferramenta_inexistente',arguments:{}}]};
  onModel=async()=>{if(++models===2){reached();await released;}};
  try{
    const receipt=await enqueue(a,c);await arrived;
    await holdConversation(c.ref.id,receipt.ref.id,async()=>{go();});
    assert.equal(await until(receipt.ref.id,['failed'],5000),'failed');
  }finally{go();onModel=undefined;respond=()=>({answer:'Sem fontes',citations:[]});}
});

test('cancel in queue and with If-Match: queued turns cancelled on time; old version gives conflict',async()=>{
  const a=await agent(),c=await conversation(a);respond=answer;
  await workers.stop();
  try{
    const receipt=await enqueue(a,c);assert.equal(receipt.state,'queued');
    await assert.rejects(tess.cancelInvocation(auth(),receipt.ref.id,receipt.version+7,randomUUID(),ctx),(e:unknown)=>e instanceof Refusal&&e.code==='revision_conflict');
    const key=randomUUID(),done=await tess.cancelInvocation(auth(),receipt.ref.id,receipt.version,key,ctx);
    assert.equal(done.state,'cancelled');assert.equal((await tess.cancelInvocation(auth(),receipt.ref.id,receipt.version,key,ctx)).state,'cancelled','repeat with the same key');
    assert.deepEqual((await events(receipt.ref.id)).map(e=>e.kind),['queued','cancelled']);
    await assert.rejects(tess.cancelInvocation(auth(human('bob')),receipt.ref.id,undefined,randomUUID(),ctx),(e:unknown)=>e instanceof Refusal&&e.code==='not_found');
  }finally{workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});}
});

test('access revoked between two steps: the resumption fails and nothing from the revoked source reaches the model',async()=>{
  await tess.registerDocument(auth(modeler()),{id:'revogavel',title:'Atendimento',text:'CONTEUDO_REVOGAVEL do atendimento.',classification:'internal'},randomUUID(),undefined,ctx);
  const a=await agent({policyDocuments:['revogavel']}),c=await conversation(a);respond=answer;
  crashAt='after_save:model_completed';
  const receipt=await enqueue(a,c);
  for(let n=0;n<400&&crashAt;n++)await sleep(10);
  assert.equal(crashAt,undefined,'the fall happened after the first step');
  const callsBefore=destination.observed.calls;
  await w.rule(A,{policyId:'ana-docs',subject:{kind:'human',id:'ana'},resource:{kind:'knowledge-chunk'},operations:['read'],expiresAt:new Date(0)});
  try{
    assert.equal(await until(receipt.ref.id,['failed']),'failed');
    const failed=await row(receipt.ref.id);assert.ok(['forbidden','policy_revoked','not_found'].includes(failed.error.code),failed.error.code);
    assert.equal(destination.observed.calls,callsBefore,'the model was not called again');
    assert.ok(!destination.observed.lastBody.includes('CONTEUDO_REVOGAVEL')||callsBefore===destination.observed.calls);
    assert.equal((await tess.getConversation(auth(),c.ref.id,ctx)).messages.length,0);
  }finally{await w.rule(A,{policyId:'ana-docs',subject:{kind:'human',id:'ana'},resource:{kind:'knowledge-chunk'},operations:['read']});}
});

test('effect_uncertain: non-deduplicate destination is not repeated blindly; only cancel solves',async()=>{
  const a=await agent();
  const special=createTessService({policy:{versionKey:w.policyKey},router,catalog:w.catalog,ontology:w.ontology,actions:w.actions,nonDedupTools:['object'],faults:point=>{if(crashAt===point){crashAt=undefined;throw new InjectedCrash(point);}}});
  const object=await readRef(w,ana(),'delivery:ENT-01'),c=await conversation(a);
  let n=0;respond=p=>++n===1?{toolCalls:[{name:'object',arguments:{resource:{...object.resource,version:`r${object.revision}`}}}]}:answer(p);
  await workers.stop();crashAt='after_save:step_started';
  try{
    const receipt=await special.enqueue(auth(),a.id,{mode:'ask',conversation:c.ref,prompt:'Leia',sources:[],budget},randomUUID(),c.revision,ctx);
    const opts={db:w.app,tenantId:A,leaseMs:300,heartbeatMs:3_600_000,identityFor:testIdentity};
    await special.work({...opts,workerId:'crash'});
    assert.equal((await row(receipt.ref.id)).state,'running');
    await sleep(400);
    await special.work({...opts,workerId:'retake'});
    const r=await row(receipt.ref.id);assert.equal(r.state,'effect_uncertain');assert.equal(r.error.code,'effect_uncertain');
    const log=await events(receipt.ref.id);assert.ok(log.some(e=>e.kind==='effect_uncertain'));
    // The conversation remains busy until human resolution; canceling solves.
    await assert.rejects(special.enqueue(auth(),a.id,{mode:'ask',conversation:c.ref,prompt:'Outra',sources:[],budget},randomUUID(),c.revision,ctx),(e:unknown)=>e instanceof Refusal&&e.code==='revision_conflict');
    assert.equal((await special.cancelInvocation(auth(),receipt.ref.id,undefined,randomUUID(),ctx)).state,'cancelled');
    assert.equal(n,1,'the model only answered once');
  }finally{workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});}
});

test('events: status and event in the same transaction, payload without content, and Ask first track',async()=>{
  const a=await agent(),c=await conversation(a);respond=answer;
  const receipt=await enqueue(a,c);await until(receipt.ref.id,['succeeded']);
  const currentStep=async()=>(await w.testDb.admin.query('SELECT current_step FROM tess.agent_invocations WHERE invocation_id=$1',[receipt.ref.id])).rows[0].current_step as number;
  const stepBefore=await currentStep();
  // Mid-failure: UPDATE and invalid event undo together.
  await assert.rejects(w.run(A,async s=>{await s.query("UPDATE tess.agent_invocations SET current_step=99 WHERE invocation_id=$1",[receipt.ref.id]);await emitInvocationEvent(s,WS,receipt.ref.id,1,'inventado' as never);}));
  assert.equal(await currentStep(),stepBefore);
  const log=await events(receipt.ref.id);
  assert.deepEqual(log.map(e=>e.seq),log.map((_,n)=>n+1));
  const dump=JSON.stringify(log);
  for(const forbidden of ['Explique atendimento','Resposta com fontes autorizadas','SELECT','Bearer'])assert.ok(!dump.includes(forbidden),`payload does not charge ${forbidden}`);
  assert.deepEqual(log.map(e=>e.kind).filter(k=>['queued','started','model_completed','succeeded'].includes(k)),['queued','started','model_completed','succeeded']);
  // Ask first: awaiting_approval, approved and resumed with the same receipt.
  const object=await readRef(w,ana(),'delivery:ENT-01');
  const c0=await conversation(a),asking=await tess.patchConversation(auth(),c0.ref.id,{approvalMode:'ask'},c0.revision,ctx);
  let n=0;respond=p=>++n===1?{toolCalls:[{name:'object',arguments:{resource:{...object.resource,version:`r${object.revision}`}}}]}:answer(p);
  const gated=await enqueue(a,asking);assert.equal(await until(gated.ref.id,['awaiting_approval']),'awaiting_approval');
  const waiting=await tess.getConversation(auth(),asking.ref.id,ctx),step=waiting.messages.at(-1)!.steps![0]!;
  await tess.decideStep(auth(),asking.ref.id,step.id!,'approve',waiting.revision,randomUUID(),ctx,15000);
  assert.equal(await until(gated.ref.id,['succeeded']),'succeeded');
  assert.deepEqual((await events(gated.ref.id)).map(e=>e.kind).filter(k=>['awaiting_approval','approved','succeeded'].includes(k)),['awaiting_approval','approved','succeeded']);
});

test('DAT-303 API token: the scope of the token is within Tess (source denied and tool without family failure; with family reads)',async()=>{
  const a=await agent(),object=await readRef(w,ana(),'delivery:ENT-01');
  const source={...object.resource,version:`r${object.revision}`};
  const tokenCtx=(...scopes:Array<[string,'read'|'write']>)=>({...ctx,tokenScopes:scopes.map(([family,access])=>({family,access}))});
  const enq=(c:Conversation,scopes:Array<[string,'read'|'write']>,sources:unknown[]=[])=>tess.enqueue(auth(),a.id,{mode:'ask',conversation:c.ref,prompt:'Explique atendimento',sources,budget},randomUUID(),c.revision,tokenCtx(...scopes));
  const stepsOf=async(c:Conversation)=>(await tess.getConversation(auth(),c.ref.id,ctx)).messages.at(-1)!.steps??[];
  // 1) Tess only token: source of request is refused before recording the invocation
  const c1=await conversation(a);respond=answer;
  await assert.rejects(()=>enq(c1,[['tess','write']],[source]),(e:any)=>e?.status===403);
  assert.equal((await w.testDb.admin.query('SELECT 1 FROM tess.agent_invocations WHERE conversation_id=$1',[c1.ref.id])).rows.length,0,'nada foi enfileirado');
  // 2) Tess only token: object tool fails step, nothing is read and invocation ends
  let n=0;respond=p=>++n===1?{toolCalls:[{name:'object',arguments:{resource:source}}]}:answer(p);
  const c2=await conversation(a),r2=await enq(c2,[['tess','write']]);
  assert.equal(await until(r2.ref.id,['succeeded','failed']),'succeeded');
  const s2=(await stepsOf(c2)).find(x=>x.toolName==='object'||x.title?.includes('object')||x.state==='failed');
  assert.ok(s2&&s2.state==='failed','the unspecified tool step failed');
  assert.match(String(s2!.output??''),/no ontologia read access/);
  // 3) token with the ontology family: the same tool wheel
  n=0;respond=p=>++n===1?{toolCalls:[{name:'object',arguments:{resource:source}}]}:answer(p);
  const c3=await conversation(a),r3=await enq(c3,[['tess','write'],['ontologia','read']],[source]);
  assert.equal(await until(r3.ref.id,['succeeded','failed']),'succeeded');
  assert.ok((await stepsOf(c3)).some(x=>x.state==='done'),'with the family, the step concludes');
  // 4) the scope is in the line of invocation (survives the resumption) and person session does not record scope
  const meta=(await w.testDb.admin.query('SELECT meta FROM tess.agent_invocations WHERE invocation_id=$1',[r3.ref.id])).rows[0].meta;
  assert.equal(meta.authorizationOrigin,'token');
  assert.deepEqual(meta.tokenScopes,[{family:'tess',access:'write'},{family:'ontologia',access:'read'}]);
  const c4=await conversation(a);respond=answer;const r4=await enqueue(a,c4);await until(r4.ref.id,['succeeded']);
  const sessionMeta=(await w.testDb.admin.query('SELECT meta FROM tess.agent_invocations WHERE invocation_id=$1',[r4.ref.id])).rows[0].meta;
  assert.equal(sessionMeta.authorizationOrigin,'session');
  assert.equal(sessionMeta.tokenScopes,undefined);
});

test('DAT-303 common receipt and registration of the model revalidate scope and ACL before returning sources',async()=>{
  const a=await agent(),c=await conversation(a),object=await readRef(w,ana(),'delivery:ENT-01');
  const source={...object.resource,version:`r${object.revision}`};
  respond=answer;
  const queued=await enqueue(a,c,{sources:[source]});
  const completed=await tess.waitInvocation(auth(),queued.ref.id,ctx,15000);
  assert.equal(completed.state,'succeeded');
  assert.ok(completed.result?.sources.some(s=>s.resource.id===source.id));
  const modelId=completed.result!.modelInvocations[0]!.id;
  const model=await auth()(async({session,identity})=>unwrap(await router.getInvocation(session,identity,modelId,ctx)));

  let sourceReads=0,aclRevoked=false;
  const guarded=createTessService({policy:{versionKey:w.policyKey},router,catalog:w.catalog,ontology:{
    ...w.ontology,
    getObject:(...args)=>{
      sourceReads++;
      return aclRevoked?Promise.resolve(new Denied(404,'not_found')):w.ontology.getObject(...args);
    },
  }});
  const tessOnly={...ctx,tokenScopes:[{family:'tess',access:'read'}] as const};
  const ontologyRead={...ctx,tokenScopes:[...tessOnly.tokenScopes,{family:'ontologia',access:'read'}] as const};
  const hidden=(e:unknown)=>e instanceof Refusal&&e.status===404&&e.code==='not_found';
  await assert.rejects(guarded.getInvocation(auth(),queued.ref.id,tessOnly),hidden);
  await assert.rejects(guarded.validateModelInvocation(auth(),model,tessOnly),hidden);
  assert.equal(sourceReads,0,'without family, none of the readers consults the source');

  assert.equal((await guarded.getInvocation(auth(),queued.ref.id,ontologyRead)).result?.answer,completed.result!.answer);
  assert.equal((await guarded.validateModelInvocation(auth(),model,ontologyRead)).answer,model.answer);
  assert.equal(sourceReads,2,'both readers consult the source with the current scope.');

  aclRevoked=true;
  await assert.rejects(guarded.getInvocation(auth(),queued.ref.id,ontologyRead),hidden);
  await assert.rejects(guarded.validateModelInvocation(auth(),model,ontologyRead),hidden);
  assert.equal(sourceReads,4,'the correct scope continues depending on the current ACL');
  aclRevoked=false;

  assert.deepEqual((await row(queued.ref.id)).checkpoint,{historyOriginsVerified:true});
  // Synthetic receipt in the old format, no proof of the history used in the answer.
  await w.testDb.admin.query("UPDATE tess.agent_invocations SET checkpoint=NULL WHERE invocation_id=$1",[queued.ref.id]);
  await assert.rejects(guarded.getInvocation(auth(),queued.ref.id,ontologyRead),hidden);
  await assert.rejects(guarded.validateModelInvocation(auth(),model,ontologyRead),hidden);
  assert.equal(sourceReads,4,'no source rereading when receipt history has no proof');
  assert.equal((await guarded.getInvocation(auth(),queued.ref.id,ctx)).result?.answer,completed.result!.answer);
});

test('DAT-303 old work without proof of authorization or history does not start or resume step in flight',async()=>{
  const a=await agent(),c=await conversation(a);
  await workers.stop();
  try{
    const queued=await enqueue(a,c);
    await w.testDb.admin.query("UPDATE tess.agent_invocations SET meta=meta-'authorizationOrigin' WHERE invocation_id=$1",[queued.ref.id]);
    const modelCalls=destination.observed.calls;
    assert.equal(await tess.work({db:w.app,tenantId:A,workerId:'dat303-legacy-test',identityFor:testIdentity}),true);
    const closed=await row(queued.ref.id);
    assert.equal(closed.state,'failed');
    assert.equal(closed.error.code,'invalid_transition');
    assert.equal(closed.lease_owner,null);
    assert.equal(destination.observed.calls,modelCalls);

    const c2=await conversation(a),object=await readRef(w,ana(),'delivery:ENT-01');
    respond=()=>({toolCalls:[{name:'object',arguments:{resource:{...object.resource,version:`r${object.revision}`}}}]});
    crashAt='after_save:step_started';
    const tokenCtx={...ctx,tokenScopes:[{family:'tess',access:'write'},{family:'ontologia',access:'read'}] as const};
    const running=await tess.enqueue(auth(),a.id,{mode:'ask',conversation:c2.ref,prompt:'Leia o objeto fictício',sources:[],budget},randomUUID(),c2.revision,tokenCtx);
    assert.equal(await tess.work({db:w.app,tenantId:A,workerId:'dat303-before-interruption',identityFor:testIdentity}),true);
    const interrupted=await row(running.ref.id);
    assert.equal(interrupted.state,'running');
    assert.equal(interrupted.checkpoint.inflight.tool,'object');
    await w.testDb.admin.query("UPDATE tess.agent_invocations SET checkpoint=checkpoint-'historyOriginsVerified',lease_until=clock_timestamp()-interval '1 second' WHERE invocation_id=$1",[running.ref.id]);
    const callsBeforeResume=destination.observed.calls;
    assert.equal(await tess.work({db:w.app,tenantId:A,workerId:'dat303-after-interruption',identityFor:testIdentity}),true);
    const uncertain=await row(running.ref.id);
    assert.equal(uncertain.state,'effect_uncertain');
    assert.deepEqual(uncertain.checkpoint.inflight,interrupted.checkpoint.inflight);
    assert.equal(destination.observed.calls,callsBeforeResume);
    assert.equal((await tess.cancelInvocation(auth(),running.ref.id,undefined,randomUUID(),ctx)).state,'cancelled');
  }finally{crashAt=undefined;workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});}
});

test('forget the conversation erases the invocations and events; the subsequent ledger does not resurrect anything',async()=>{
  const a=await agent(),c=await conversation(a);respond=answer;
  const receipt=await enqueue(a,c);await until(receipt.ref.id,['succeeded']);
  assert.ok((await events(receipt.ref.id)).length>0);
  const current=await tess.getConversation(auth(),c.ref.id,ctx);
  await tess.forgetConversation(auth(),c.ref.id,{resources:[current.ref],reason:'user_request'},current.revision,randomUUID(),ctx);
  assert.equal((await w.testDb.admin.query('SELECT 1 FROM tess.agent_invocations WHERE conversation_id=$1',[c.ref.id])).rows.length,0);
  assert.equal((await w.testDb.admin.query('SELECT 1 FROM tess.invocation_events WHERE invocation_id=$1',[receipt.ref.id])).rows.length,0);
  await assert.rejects(w.run(A,s=>s.query("INSERT INTO tess.invocation_events(tenant_id,workspace_id,invocation_id,seq,kind,attempt) VALUES($1,$2,$3,1,'queued',0)",[A,WS,receipt.ref.id])),'sem invocação não há evento');
});

test('HTTP: 202 with the receipt without Prefer, 200 with Prefer: wait, GET shows the progress and disconnecting the client does not change the result',async()=>{
  const idp=await TestIdp.start(),unexpected:unknown[]=[];
  const identity=createIdentityService({config:idp.config()});
  const api=buildApp({modules:[tessModule],context:{readiness:[],db:w.app,models:router,tess,security:{identity,policy:{versionKey:w.policyKey},search:createSearchService({cursorKey:w.policyKey,policyVersionKey:w.policyKey}),catalog:w.catalog,ontology:w.ontology,actions:w.actions}},onError:e=>unexpected.push(e)});
  await w.run(A,s=>grantMembership(s,{actor:modeler().principal,requestId:'durable-grant'},{workspaceId:WS,subjectId:'ana',subjectKind:'human',groups:['planners']}));
  const token=await idp.token({sub:'ana',tenant:A,workspace:WS});
  const call=async(method:'GET'|'POST',url:string,body?:unknown,headers:Record<string,string>={})=>{
    const r=await api.inject({method,url,headers:{authorization:`Bearer ${token}`,...headers,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{payload:JSON.stringify(body)})});
    return {status:r.statusCode,body:r.body?JSON.parse(r.body):null,headers:r.headers};
  };
  try{
    const a=await agent(),c=await conversation(a),body={mode:'ask',conversation:c.ref,prompt:'Explique',sources:[],budget};
    respond=answer;onModel=async()=>{await sleep(400);};
    const accepted=await call('POST',`/v1/agents/${a.id}/invocations`,body,{'idempotency-key':'dur-202','if-match':`"${c.revision}"`});
    assert.equal(accepted.status,202,JSON.stringify(accepted.body));assert.ok(isValid('TessInvocationReceipt',accepted.body));// The worker of the same process can claim before the answer leaves: the receipt shows the current state, never terminal without waiting.
    assert.ok(['queued','running'].includes(accepted.body.state),accepted.body.state);assert.equal(accepted.headers.location,`/v1/agent-invocations/${accepted.body.ref.id}`);
    const seen=new Set<string>();
    for(let n=0;n<300;n++){const got=await call('GET',accepted.headers.location as string);assert.equal(got.status,200);assert.ok(isValid('TessInvocationReceipt',got.body));seen.add(got.body.state);if(got.body.state==='succeeded'){assert.ok(isValid('TessInvocation',got.body.result));break;}await sleep(30);}
    assert.ok(seen.has('succeeded')&&(seen.has('running')||seen.has('queued')),[...seen].join(','));
    // Same request again (same key): same receipt, no new execution.
    const replay=await call('POST',`/v1/agents/${a.id}/invocations`,body,{'idempotency-key':'dur-202','if-match':`"${c.revision}"`});assert.equal(replay.status,202);assert.equal(replay.body.ref.id,accepted.body.ref.id);
    // Prefer: wait keeps the answer of always.
    const c2=await conversation(a);
    const waited=await call('POST',`/v1/agents/${a.id}/invocations`,{...body,conversation:c2.ref},{'idempotency-key':'dur-wait','if-match':`"${c2.revision}"`,prefer:'wait=30'});
    assert.equal(waited.status,200,JSON.stringify(waited.body));assert.ok(isValid('TessInvocation',waited.body));assert.equal(waited.headers['preference-applied'],'wait=30');
    // Prefer: wait that pops returns 202 with the state of now; execution follows.
    onModel=async()=>{await sleep(1500);};const c3=await conversation(a);
    const slow=await call('POST',`/v1/agents/${a.id}/invocations`,{...body,conversation:c3.ref},{'idempotency-key':'dur-slow','if-match':`"${c3.revision}"`,prefer:'wait=0'});
    assert.equal(slow.status,202);
    // Disconnect client: Opens a real server, aborts the wait and checks that the execution ends itself.
    const c4=await conversation(a);await api.listen({port:0,host:'127.0.0.1'});
    const port=(api.server.address() as {port:number}).port,abort=new AbortController();
    const pending=fetch(`http://127.0.0.1:${port}/v1/agents/${a.id}/invocations`,{method:'POST',signal:abort.signal,headers:{authorization:`Bearer ${token}`,'content-type':'application/json','idempotency-key':'dur-drop','if-match':`"${c4.revision}"`,prefer:'wait=60'},body:JSON.stringify({...body,conversation:c4.ref})}).catch(()=>null);
    // It only disconnects after the server has queued the request (waiting for a fixed time depended on the machine and sometimes failed).
    const enqueued=async()=>(await w.testDb.admin.query("SELECT invocation_id FROM tess.agent_invocations WHERE idempotency_key='dur-drop'")).rows[0]?.invocation_id as string|undefined;
    let dropped:string|undefined;for(const start=Date.now();!(dropped=await enqueued());){assert.ok(Date.now()-start<15_000,'request failed to server');await sleep(50);}
    abort.abort();await pending.catch(()=>{});
    assert.equal(await until(dropped,['succeeded']),'succeeded');
    assert.equal((await tess.getConversation(auth(),c4.ref.id,ctx)).messages.length,2);
    // Canceling by new route requires Idempotency-Key and If-Match.
    const c5=await conversation(a);await workers.stop();
    try{
      const q=await call('POST',`/v1/agents/${a.id}/invocations`,{...body,conversation:c5.ref},{'idempotency-key':'dur-cancel','if-match':`"${c5.revision}"`});
      assert.equal((await call('POST',`/v1/agent-invocations/${q.body.ref.id}/cancel`,{},{'idempotency-key':'dur-c1'})).status,400,'without If-Match');
      const cancelled=await call('POST',`/v1/agent-invocations/${q.body.ref.id}/cancel`,{},{'idempotency-key':'dur-c1','if-match':`"${q.body.version}"`});
      assert.equal(cancelled.status,200,JSON.stringify(cancelled.body));assert.equal(cancelled.body.state,'cancelled');
    }finally{workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});}
    assert.deepEqual(unexpected,[]);
  }finally{onModel=undefined;await api.close();await idp.stop();}
});
test('DAT-175 finish-now: request after step 1; the answer leaves without 2nd and 3rd, with only one event finish_requested and idempotence',async()=>{
  const a=await agent({tools:[{name:'object',maxCalls:3}]});
  const object=await readRef(w,ana(),'delivery:ENT-01'),c=await conversation(a);
  const call={toolCalls:[{name:'object',arguments:{resource:{...object.resource,version:`r${object.revision}`}}}]};
  let models=0,id='',key=randomUUID();
  respond=p=>{const text=JSON.stringify(p.messages);return text.includes('resposta mais rápida')?answer(p):call;};
  onModel=async()=>{if(++models===2)await sleep(1500);};
  try{
    const receipt=await enqueue(a,c);id=receipt.ref.id;
    // The application enters after the 1st step completed, with the model the next time still in flight.
    for(let n=0;n<300&&!(await events(id)).some(e=>e.kind==='step_completed');n++)await sleep(20);
    await tess.finishNow(auth(),id,undefined,key,ctx);
    assert.equal(await until(id,['succeeded','failed']),'succeeded');
    const log=await events(id);
    assert.equal(log.filter(e=>e.kind==='finish_requested').length,1);
    let done=await tess.getInvocation(auth(),id,ctx);
    for(let n=0;n<100&&!done.result;n++){await sleep(30);done=await tess.getInvocation(auth(),id,ctx);}
    assert.equal(done.result!.steps.filter(s=>s.kind==='read'&&s.name==='object').length,1,'Only the 1st step of tool has rotated');
    assert.equal(models,3,'two tool requests and the final call');
    assert.ok(done.result!.answer.length>0);
    // Repeating the request (the same key) or asking after the end does not change anything.
    const again=await tess.finishNow(auth(),id,undefined,key,ctx);assert.equal(again.state,'succeeded');
    assert.equal((await events(id)).filter(e=>e.kind==='finish_requested').length,1);
  }finally{onModel=undefined;respond=()=>({answer:'Sem fontes',citations:[]});}
});
test('DAT-214 tool quota: ask for more calls than the limit does not drop the call; rotates to the quota and the model is warned',async()=>{
  const a=await agent({tools:[{name:'object',maxCalls:2}]});
  const object=await readRef(w,ana(),'delivery:ENT-01'),c=await conversation(a);
  const call={name:'object',arguments:{resource:{...object.resource,version:`r${object.revision}`}}};
  let sawWarning=false;
  respond=p=>{const text=JSON.stringify(p.messages);if(text.includes('passaram do limite')){sawWarning=true;return answer(p);}return {toolCalls:[call,call,call]};};
  try{
    const receipt=await enqueue(a,c);
    assert.equal(await until(receipt.ref.id,['succeeded','failed']),'succeeded',JSON.stringify((await row(receipt.ref.id)).error));
    assert.equal(sawWarning,true,'the model received the warning of what did not run');
    let done=await tess.getInvocation(auth(),receipt.ref.id,ctx);
    for(let n=0;n<100&&!done.result;n++){await sleep(30);done=await tess.getInvocation(auth(),receipt.ref.id,ctx);}
    assert.equal(done.result!.steps.filter(s=>s.kind==='read'&&s.name==='object').length,2,'only the quota has rolled');
  }finally{respond=()=>({answer:'Sem fontes',citations:[]});}
});
test('DAT-214 tool out agent continues denied (forbidden), without running',async()=>{
  const a=await agent({tools:[{name:'object',maxCalls:2}]});
  const c=await conversation(a);
  respond=()=>({toolCalls:[{name:'run_sql',arguments:{sql:'SELECT 1'}}]});
  try{
    const receipt=await enqueue(a,c);
    assert.equal(await until(receipt.ref.id,['succeeded','failed']),'failed');
    assert.equal((await row(receipt.ref.id)).error.code,'forbidden');
  }finally{respond=()=>({answer:'Sem fontes',citations:[]});}
});
