// DAT-174 T2: Tess live response. Delta text while the template writes, SSE event route (Last-Event-ID, NOTIFY perdido/duplicado, revocation,
// connection limit) and guarantee that partial tool argument never executes anything.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createModelRouter,createLlamaTransport } from '@datacube/ai-router';
import type { WithScope,ModelRouter } from '@datacube/ai-router';
import { canary,chatReply,reply,labEgress } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import { unwrap } from '@datacube/catalog';
import { isValid,Refusal } from '@datacube/contracts-ts';
import type { Conversation,ResourceRef,TessAgentSpec } from '@datacube/contracts-ts';
import { createIdentityService,grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { buildApp } from '@datacube/api';
import tessModule from '../../../../api/src/modules/tess.ts';
import { createTessService,createLiveBus,emitInvocationEvent } from '../../src/index.ts';
import { startTessListener } from '../../../../api/src/tess-listener.ts';
import type { TessListener } from '../../../../api/src/tess-listener.ts';
import type { TessService } from '../../src/index.ts';
import { A,B,WS,buildWorld,modeler,human,asTess,ctx,readRef } from '../../../../actions/test/pg/world.ts';
import type { World } from '../../../../actions/test/pg/world.ts';
import { startWorkers,testIdentity } from './workers.ts';
import type { Workers } from './workers.ts';

let w:World,tess:TessService,router:ModelRouter,destination:Canary,workers:Workers;
let respond:(payload:Record<string,unknown>)=>unknown=()=>({answer:'Sem fontes',citations:[]});
let onModel:((res:import('node:http').ServerResponse)=>Promise<void>)|undefined;
let streamer:((res:import('node:http').ServerResponse,p:Record<string,unknown>)=>Promise<void>)|undefined;
let bus:ReturnType<typeof createLiveBus>,listener:TessListener;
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
  destination=await canary(async(p,res)=>{await onModel?.(res);if(p.stream===true&&streamer){await streamer(res,p);return;}const output=respond(p);reply(res,chatReply(typeof output==='string'?output:JSON.stringify(output)));});
  router=createModelRouter({policy:{versionKey:w.policyKey},db:w.app,transports:{local:createLlamaTransport({egress:labEgress([destination.port])})}});
  bus=createLiveBus();listener=startTessListener({connectionString:w.testDb.adminUrl});await listener.ready(10000);
  tess=createTessService({policy:{versionKey:w.policyKey},router,catalog:w.catalog,ontology:w.ontology,actions:w.actions,live:bus});
  workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});
  for(const subject of [{kind:'human' as const,id:'modeler'},{kind:'human' as const,id:'ana'},{kind:'service' as const,id:'svc-tess'}])
    for(const kind of ['agent','conversation','tool','model','model-invocation','agent-invocation','provider','routing-policy','memory'])await w.rule(A,{policyId:`${subject.id}-${kind}`,subject,resource:{kind},operations:['create','write','read','invoke']});
  for(const subject of [{kind:'human' as const,id:'modeler'},{kind:'human' as const,id:'ana'},{kind:'service' as const,id:'svc-tess'}])await w.rule(A,{policyId:`${subject.id}-docs`,subject,resource:{kind:'knowledge-chunk'},operations:['create','write','read']});
  await w.run(A,async s=>{
    const p=unwrap(await router.createProvider(s,modeler(),{id:'local',kind:'local',endpoint:destination.endpoint,regions:['lab'],retention:'none',allowed:true},'provider',ctx));
    const m=unwrap(await router.createModel(s,modeler(),{id:'model',provider:p.ref,providerModelId:'synthetic-test',providerRevision:'fixed',reproducibility:'pinned',capabilities:['text'],contextTokens:200000,price:{currency:'USD',inputPerMillion:'0',outputPerMillion:'0',observedAt:'2026-10-23T00:00:00Z'},allowed:true},'model',ctx));
    unwrap(await router.createRoutingPolicy(s,modeler(),{id:'default',mode:'rules',allowedModels:[m.ref],regions:['lab'],retention:'none',externalContextAllowed:false,budgetUsd:'0',rules:{pinnedByMode:{ask:'model',explain:'model',act:'model'}}},'policy',ctx));
  });
  await startHttp();
});
after(async()=>{await workers?.stop();await listener?.stop();await destination?.close();await w?.close();});

// --------real HTTP: Fastify server in own port, SSE client by match --------
process.env.DATACUBE_TESS_STREAM_HEARTBEAT_MS='400';
let idp:TestIdp,api:ReturnType<typeof buildApp>,port:number,tokenAna:string,tokenBia:string;
const unexpected:unknown[]=[];
const liveContext:{bus:typeof bus;listener:TessListener|null}={bus:undefined as never,listener:null};
async function startHttp(){
  idp=await TestIdp.start();
  const identity=createIdentityService({config:idp.config()});
  liveContext.bus=bus;liveContext.listener=listener;
  api=buildApp({modules:[tessModule],context:{readiness:[],db:w.app,models:router,tess,tessLive:liveContext,security:{identity,policy:{versionKey:w.policyKey},search:createSearchService({cursorKey:w.policyKey,policyVersionKey:w.policyKey}),catalog:w.catalog,ontology:w.ontology,actions:w.actions}},onError:e=>unexpected.push(e)});
  for(const who of ['ana','bia'])await w.run(A,s=>grantMembership(s,{actor:modeler().principal,requestId:`live-grant-${who}`},{workspaceId:WS,subjectId:who,subjectKind:'human',groups:['planners']}));
  for(const kind of ['agent','conversation','agent-invocation','model-invocation'])await w.rule(A,{policyId:`bia-${kind}`,subject:{kind:'human',id:'bia'},resource:{kind},operations:['create','write','read','invoke']});
  await api.listen({port:0,host:'127.0.0.1'});port=(api.server.address() as {port:number}).port;
  tokenAna=await idp.token({sub:'ana',tenant:A,workspace:WS});tokenBia=await idp.token({sub:'bia',tenant:A,workspace:WS});
}
after(async()=>{await api?.close();await idp?.stop();});

interface Frame{id:string|null;event:string;data:any;at:number}
interface Sse{status:number;problem:any;frames:Frame[];ended:boolean;close():void;until(pred:(f:Frame)=>boolean,ms?:number):Promise<Frame>;settled(ms?:number):Promise<void>}
/** Opens the stream and accumulates the frames in the background; each wait is by condition, never by fixed time. */
async function openSse(id:string,options:{headers?:Record<string,string>;query?:string;token?:string}={}):Promise<Sse>{
  const controller=new AbortController();
  const response=await fetch(`http://127.0.0.1:${port}/v1/agent-invocations/${id}/events${options.query??''}`,{headers:{authorization:`Bearer ${options.token??tokenAna}`,accept:'text/event-stream',...options.headers},signal:controller.signal});
  const frames:Frame[]=[];const state={ended:false};
  if(!response.ok){const problem=await response.json().catch(()=>null);return {status:response.status,problem,frames,ended:true,close:()=>{},until:async()=>{throw new Error('no stream');},settled:async()=>{}};}
  const reader=response.body!.getReader(),decoder=new TextDecoder();
  void(async()=>{
    let buffer='';
    try{for(;;){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});
      let at:number;while((at=buffer.indexOf('\n\n'))!==-1){const block=buffer.slice(0,at);buffer=buffer.slice(at+2);
        let idLine:string|null=null,event='message',data='';for(const line of block.split('\n')){if(line.startsWith('id: '))idLine=line.slice(4);else if(line.startsWith('event: '))event=line.slice(7);else if(line.startsWith('data: '))data+=line.slice(6);}
        if(data)frames.push({id:idLine,event,data:JSON.parse(data),at:Date.now()});}}}catch{/* cut */}
    state.ended=true;
  })();
  const sse:Sse={status:response.status,problem:null,frames,get ended(){return state.ended;},close:()=>controller.abort(),
    async until(pred,ms=15000){for(const start=Date.now();;){const hit=frames.find(pred);if(hit)return hit;if(state.ended)throw new Error(`stream closed without the expected frame: ${frames.map(f=>f.event).join(',')}`);if(Date.now()-start>ms)throw new Error(`frame did not arrive: ${frames.map(f=>f.event).join(',')}`);await sleep(10);}},
    async settled(ms=15000){for(const start=Date.now();!state.ended;){if(Date.now()-start>ms)throw new Error('stream not closed');await sleep(10);}}};
  return sse;
}
const post=async(a:TessAgentSpec,c:Conversation,key:string,extra:Record<string,unknown>={})=>{
  const r=await fetch(`http://127.0.0.1:${port}/v1/agents/${a.id}/invocations`,{method:'POST',headers:{authorization:`Bearer ${tokenAna}`,'content-type':'application/json','idempotency-key':key,'if-match':`"${c.revision}"`},body:JSON.stringify({mode:'ask',conversation:c.ref,prompt:'Explique',sources:[],budget,...extra})});
  return {status:r.status,body:await r.json() as any};
};
const pieces=['{"answer":"Pri','meira parte, ','segunda parte.","citations":[]}'];
const delta=(text:string)=>`data: ${JSON.stringify({choices:[{index:0,delta:{content:text},finish_reason:null}]})}\n\n`;
const finish=`data: ${JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})}\n\ndata: ${JSON.stringify({choices:[],usage:{prompt_tokens:5,completion_tokens:7}})}\n\ndata: [DONE]\n\n`;
const speak=(parts:string[],gate?:Promise<void>)=>async(res:import('node:http').ServerResponse)=>{
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const part of parts){res.write(delta(part));await sleep(40);}
  if(gate)await gate;
  res.end(finish);
};
const durable=(s:Sse)=>s.frames.filter(f=>f.id!==null);
const raw=(id:string,seq:number,kind:string)=>w.testDb.admin.query("INSERT INTO tess.invocation_events(tenant_id,workspace_id,invocation_id,seq,kind,attempt,payload) VALUES($1,$2,$3,$4,$5,0,'{}')",[A,WS,id,seq,kind]);

test('the text arrives in deltas while the model writes, before the end; durable events in order and only with references to the text.',async()=>{
  const a=await agent(),c=await conversation(a);
  let release:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;});
  streamer=speak(pieces,gate);
  try{
    const accepted=await post(a,c,'live-1');assert.equal(accepted.status,202,JSON.stringify(accepted.body));
    const id=accepted.body.ref.id as string,sse=await openSse(id);assert.equal(sse.status,200);
    // The template still holds the answer (gate): the text is already on the screen.
    let typed='';
    await sse.until(f=>{typed=sse.frames.filter(x=>x.event==='delta'||x.event==='snapshot').map(x=>x.data.text as string).join('');return typed.includes('segunda parte.');});
    assert.ok(!sse.frames.some(f=>f.event==='succeeded'||f.event==='end'),'It\'s not over yet.');
    assert.equal(typed,'Primeira parte, segunda parte.');
    assert.ok(sse.frames.filter(f=>['delta','snapshot'].includes(f.event)).every(f=>f.id===null),'live text has no id');
    release();
    await sse.until(f=>f.event==='end');await sse.settled();
    const seqs=durable(sse).map(f=>Number(f.id));
    assert.deepEqual(seqs,seqs.map((_,n)=>n+1),'consecutive ids, no gap');
    assert.deepEqual(durable(sse).map(f=>f.event),(await events(id)).map(e=>e.kind));
    for(const f of durable(sse)){assert.deepEqual(Object.keys(f.data).sort(),['at','attempt','kind','payload','seq']);assert.ok(JSON.stringify(f.data.payload).length<2048);assert.ok(!JSON.stringify(f.data).includes('Primeira'),'no content in the durable event');}
    assert.ok(durable(sse).some(f=>f.event==='model_completed'));assert.equal(durable(sse).at(-1)!.event,'succeeded');
    const done=await tess.waitInvocation(auth(),id,ctx,10000);assert.equal(done.result!.answer,'Primeira parte, segunda parte.');
    // The body of the receipt has the final text; the bus was cleaned.
    assert.equal(bus.snapshot(`${A}:${id}`),null);
  }finally{release();streamer=undefined;}
});

test('Last-Event-ID and ?after= resume without gap and without repeating; invalid cursor or other invocation gives 400',async()=>{
  const a=await agent(),c=await conversation(a);respond=()=>({answer:'Sem fontes',citations:[]});streamer=undefined;
  const accepted=await post(a,c,'live-resume'),id=accepted.body.ref.id as string;
  assert.equal(await until(id,['succeeded']),'succeeded');
  const all=(await events(id)).map(e=>e.seq),last=all.at(-1)!;
  const full=await openSse(id);await full.settled();assert.deepEqual(durable(full).map(f=>Number(f.id)),all);
  for(const cursor of [0,1,Math.floor(last/2),last-1]){
    const byHeader=await openSse(id,{headers:{'last-event-id':String(cursor)}}),byQuery=await openSse(id,{query:`?after=${cursor}`});
    await byHeader.settled();await byQuery.settled();
    assert.deepEqual(durable(byHeader).map(f=>Number(f.id)),all.filter(n=>n>cursor),`header ${cursor}`);
    assert.deepEqual(durable(byQuery).map(f=>Number(f.id)),all.filter(n=>n>cursor),`query ${cursor}`);
  }
  // Cursor at the last event (terminal): nothing to resend, closes with end.
  const atEnd=await openSse(id,{headers:{'last-event-id':String(last)}});await atEnd.settled();assert.deepEqual(durable(atEnd),[]);assert.equal(atEnd.frames.at(-1)!.event,'end');
  // Cursor larger than the last sec of this invocation (e.g. another invocation with more events) and invalid values: 400 before opening the stream.
  for(const bad of [String(last+1),String(last+500),'abc','-1','1.5','01']){
    const refused=await openSse(id,{headers:{'last-event-id':bad}});assert.equal(refused.status,400,bad);
  }
  assert.equal((await openSse(id,{query:`?after=${last+1}`})).status,400);
});

test('events inserted with open stream arrive; duplicate NOTIFY does not repeat frame; lost NOTIFY and droplistener are recovered by table',async()=>{
  await workers.stop();
  try{
    const a=await agent(),c=await conversation(a),receipt=await enqueue(a,c),id=receipt.ref.id;
    const sse=await openSse(id);await sse.until(f=>f.event==='queued');
    const emitNow=(kind:string)=>w.app.withTenant(A,s=>emitInvocationEvent(s,WS,id,0,kind as never,{step:1}));
    // (a) inserted during the stream: the warning wakes up reading.
    await emitNow('step_started');await sse.until(f=>f.id==='2');
    // b) duplicate warning (and a warning of another invocation): no new frame.
    for(let n=0;n<3;n++)await w.testDb.admin.query("SELECT pg_notify('tess_invocation',$1)",[`${A}:${WS}:${id}:2`]);
    await w.testDb.admin.query("SELECT pg_notify('tess_invocation',$1)",[`${A}:${WS}:outra-invocacao:9`]);
    await sleep(600);assert.deepEqual(durable(sse).map(f=>f.id),['1','2']);
    // c) Lost NOTIFY: line recorded without pg_notify; the heartbeat/timer reserve finds it. The following warning also recovers by table.
    await raw(id,3,'step_completed');await sse.until(f=>f.id==='3',5000);
    await raw(id,4,'step_started');await emitNow('step_completed');
    await sse.until(f=>f.id==='5',5000);assert.deepEqual(durable(sse).map(f=>f.id),['1','2','3','4','5']);
    // d) Listener off in the middle: the reserve (short polling) delivery by table, in order and without repeating.
    await listener.stop();
    await raw(id,6,'step_started');await sse.until(f=>f.id==='6',5000);
    liveContext.listener=listener=startTessListener({connectionString:w.testDb.adminUrl});await listener.ready(10000);
    await emitNow('cancel_requested');await sse.until(f=>f.id==='7',5000);
    await raw(id,8,'cancelled');await sse.until(f=>f.event==='end',5000);await sse.settled();
    assert.deepEqual(durable(sse).map(f=>Number(f.id)),[1,2,3,4,5,6,7,8]);
    assert.equal(sse.frames.at(-1)!.data.reason,'cancelled');
  }finally{if(!listener.connected)liveContext.listener=listener=startTessListener({connectionString:w.testDb.adminUrl});await listener.ready(10000);workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});}
});

test('Repealed access in middle closes with revoked and no payload; new connection after revocation is 404 and does not expose the old replay',async()=>{
  await workers.stop();
  try{
    const a=await agent(),c=await conversation(a),receipt=await enqueue(a,c),id=receipt.ref.id;
    const sse=await openSse(id);await sse.until(f=>f.event==='queued');
    const grant=(expiresAt?:Date)=>w.rule(A,{policyId:'ana-agent-invocation',subject:{kind:'human',id:'ana'},resource:{kind:'agent-invocation'},operations:['create','write','read','invoke'],...(expiresAt?{expiresAt}:{})});
    await grant(new Date(0));
    try{
      // Nothing new needs to happen: the heartbeat revalidation cuts itself. A new event would also wake up reading.
      await w.app.withTenant(A,s=>emitInvocationEvent(s,WS,id,0,'step_started',{step:1}));
      const revoked=await sse.until(f=>f.event==='revoked',8000);await sse.settled();
      assert.deepEqual(revoked.data,{});assert.equal(revoked.id,null);
      assert.ok(!sse.frames.some(f=>f.id==='2'),'the event after the revocation was not delivered');
      const again=await openSse(id);assert.equal(again.status,404);assert.ok(!JSON.stringify(again.problem).includes('queued'));assert.equal(again.frames.length,0);
      const resumed=await openSse(id,{headers:{'last-event-id':'0'}});assert.equal(resumed.status,404);
    }finally{await grant();}
    // Once the access is back, the stream is back to functioning from the same durable state.
    const back=await openSse(id,{headers:{'last-event-id':'1'}});assert.equal(back.status,200);await back.until(f=>f.id==='2');back.close();
  }finally{workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});}
});

test('another person and other tenant receive 404 (even with valid cursor); the route requires authentication',async()=>{
  await workers.stop();
  try{
    const a=await agent(),c=await conversation(a),receipt=await enqueue(a,c),id=receipt.ref.id;
    const other=await openSse(id,{token:tokenBia});assert.equal(other.status,404);
    assert.equal((await openSse(id,{token:tokenBia,headers:{'last-event-id':'1'}})).status,404);
    assert.equal((await openSse('invocacao-que-nao-existe')).status,404);
    const anon=await fetch(`http://127.0.0.1:${port}/v1/agent-invocations/${id}/events`);assert.equal(anon.status,401);
    // Another tenant: the authorized reading refuses by scope, before touching the table.
    await assert.rejects(tess.readEvents(auth(human('ana',B)),id,0,10,ctx),(error:unknown)=>error instanceof Refusal&&error.status===404);
    await assert.rejects(tess.readEvents(auth(human('bia')),id,0,10,ctx),(error:unknown)=>error instanceof Refusal&&[403,404].includes(error.status));
    const ok=await tess.readEvents(auth(),id,0,10,ctx);assert.equal(ok.events[0]!.kind,'queued');assert.equal(ok.lastSeq,1);
    await assert.rejects(tess.readEvents(auth(),id,2,10,ctx),(error:unknown)=>error instanceof Refusal&&error.status===400);
  }finally{workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});}
});

test('disconnect SSE in the middle does not change execution or result',async()=>{
  const a=await agent(),c=await conversation(a);
  let release:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;});
  streamer=speak(pieces,gate);
  try{
    const accepted=await post(a,c,'live-drop'),id=accepted.body.ref.id as string;
    const sse=await openSse(id);await sse.until(f=>f.event==='delta'||f.event==='snapshot');
    sse.close();await sse.settled();
    release();
    assert.equal(await until(id,['succeeded']),'succeeded');
    const done=await tess.waitInvocation(auth(),id,ctx,10000);assert.equal(done.result!.answer,'Primeira parte, segunda parte.');
    assert.equal((await tess.getConversation(auth(),c.ref.id,ctx)).messages.length,2);
  }finally{release();streamer=undefined;}
});

test('partial tool argument in the stream never performs anything or appears as live text',async()=>{
  for(const [name,parts,cut] of [
    ['corte no meio do argumento',['{"toolCalls":[{"name":"object","arguments":{"resource":{"kind":"dataset","id":"del','ivery"','}']  ,true],
    ['JSON truncado mas com fim de stream',['{"toolCalls":[{"name":"object","arguments":{"resource":{"kind":"dataset"'],false],
  ] as Array<[string,string[],boolean]>){
    const a=await agent(),c=await conversation(a);
    streamer=async res=>{res.writeHead(200,{'content-type':'text/event-stream'});for(const part of parts){res.write(delta(part));await sleep(20);}if(cut)res.destroy();else res.end(finish);};
    try{
      const accepted=await post(a,c,`live-tool-${name}`),id=accepted.body.ref.id as string;
      const sse=await openSse(id);await sse.until(f=>f.event==='end',20000);await sse.settled();
      assert.equal(await until(id,['failed']),'failed',name);
      assert.ok(!sse.frames.some(f=>f.event==='delta'||f.event==='snapshot'),`${name}: tool argument never sees live text`);
      const kinds=(await events(id)).map(e=>e.kind);
      // With the end of the stream, the call to the model is complete (model_completed, for cost) even with the truncated JSON; what cannot exist is tool step. In the stream cut or the call is complete.
      assert.ok(!kinds.includes('step_started')&&!kinds.includes('step_completed')&&(!cut||!kinds.includes('model_completed')),`${name}: no tool rotated: ${kinds.join(',')}`);
      assert.equal((await tess.getConversation(auth(),c.ref.id,ctx)).messages.length,0,name);
      assert.equal(bus.snapshot(`${A}:${id}`),null,name);
    }finally{streamer=undefined;}
  }
});

test('the connection limit per person responds 429 and releases on closing',async()=>{
  await workers.stop();
  process.env.DATACUBE_TESS_STREAM_MAX_PER_PERSON='2';
  try{
    const a=await agent(),c=await conversation(a),receipt=await enqueue(a,c),id=receipt.ref.id;
    const first=await openSse(id),second=await openSse(id);assert.equal(first.status,200);assert.equal(second.status,200);
    await first.until(f=>f.event==='queued');
    const third=await openSse(id);assert.equal(third.status,429,JSON.stringify(third.problem));
    first.close();await first.settled();
    // The release happens when the server realizes the closure: wait for condition.
    let reopened:Sse|undefined;
    for(const start=Date.now();;){reopened=await openSse(id);if(reopened.status===200)break;assert.equal(reopened.status,429);assert.ok(Date.now()-start<10000,'the slot was not released');await sleep(50);}
    reopened.close();second.close();
  }finally{delete process.env.DATACUBE_TESS_STREAM_MAX_PER_PERSON;workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});}
});

test('Secure snapshot: anyone who enters with the answer in progress gets a single snapshot with the partial text, no id; no bus, nothing',async()=>{
  const a=await agent(),c=await conversation(a);
  let release:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;});
  streamer=speak(pieces,gate);
  try{
    const accepted=await post(a,c,'live-snap'),id=accepted.body.ref.id as string;
    // Waits for the whole text to reach the bus (the model holds the end) and only then connects.
    for(const start=Date.now();(bus.snapshot(`${A}:${id}`)?.text??'')!=='Primeira parte, segunda parte.';){assert.ok(Date.now()-start<15000,'text failed to bus');await sleep(10);}
    const late=await openSse(id);await late.until(f=>f.event==='snapshot');
    assert.equal(late.frames.filter(f=>f.event==='snapshot').length,1);
    const snap=late.frames.find(f=>f.event==='snapshot')!;assert.equal(snap.id,null);assert.equal(snap.data.text,'Primeira parte, segunda parte.');
    // The snapshot comes after the durable replay.
    assert.ok(late.frames.indexOf(snap)>late.frames.findIndex(f=>f.id==='1'));
    release();await late.until(f=>f.event==='end');
  }finally{release();streamer=undefined;}
  // Invocation completed: no snapshot; the final text is in the receipt.
  const a2=await agent(),c2=await conversation(a2);respond=()=>({answer:'Sem fontes',citations:[]});
  const done=await post(a2,c2,'live-nosnap');await until(done.body.ref.id,['succeeded']);
  const after=await openSse(done.body.ref.id);await after.settled();assert.ok(!after.frames.some(f=>f.event==='snapshot'||f.event==='delta'));
});

test('no unexpected server errors',()=>{assert.deepEqual(unexpected,[]);});
