// DAT-203: GET /v1/agent-invocations/{id}/steps. Owner sees the steps (label and detail), other person and other tenant receive 404, revoked source disappears from detail
// and the table of events continues only with references.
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
import { createTessService,createLiveBus } from '../../src/index.ts';
import type { TessService } from '../../src/index.ts';
import { A,B,WS,buildWorld,modeler,human,asTess,ctx,readRef } from '../../../../actions/test/pg/world.ts';
import type { World } from '../../../../actions/test/pg/world.ts';
import { startWorkers,testIdentity } from './workers.ts';
import type { Workers } from './workers.ts';

let w:World,tess:TessService,router:ModelRouter,destination:Canary,workers:Workers;
let respond:(payload:Record<string,unknown>)=>unknown=()=>({answer:'Sem fontes',citations:[]});
let onModel:((res:import('node:http').ServerResponse)=>Promise<void>)|undefined;
let streamer:((res:import('node:http').ServerResponse,p:Record<string,unknown>)=>Promise<void>)|undefined;
let bus:ReturnType<typeof createLiveBus>;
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
  bus=createLiveBus();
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
after(async()=>{await workers?.stop();await destination?.close();await w?.close();});

// --------real HTTP: Fastify server in own port, SSE client by match --------
process.env.DATACUBE_TESS_STREAM_HEARTBEAT_MS='400';
let idp:TestIdp,api:ReturnType<typeof buildApp>,port:number,tokenAna:string,tokenBia:string;
const unexpected:unknown[]=[];
const liveContext:{bus:typeof bus;listener:null}={bus:undefined as never,listener:null};
async function startHttp(){
  idp=await TestIdp.start();
  const identity=createIdentityService({config:idp.config()});
  liveContext.bus=bus;
  api=buildApp({modules:[tessModule],context:{readiness:[],db:w.app,models:router,tess,tessLive:liveContext,security:{identity,policy:{versionKey:w.policyKey},search:createSearchService({cursorKey:w.policyKey,policyVersionKey:w.policyKey}),catalog:w.catalog,ontology:w.ontology,actions:w.actions}},onError:e=>unexpected.push(e)});
  for(const who of ['ana','bia'])await w.run(A,s=>grantMembership(s,{actor:modeler().principal,requestId:`live-grant-${who}`},{workspaceId:WS,subjectId:who,subjectKind:'human',groups:['planners']}));
  for(const kind of ['agent','conversation','agent-invocation','model-invocation'])await w.rule(A,{policyId:`bia-${kind}`,subject:{kind:'human',id:'bia'},resource:{kind},operations:['create','write','read','invoke']});
  await api.listen({port:0,host:'127.0.0.1'});port=(api.server.address() as {port:number}).port;
  tokenAna=await idp.token({sub:'ana',tenant:A,workspace:WS});tokenBia=await idp.token({sub:'bia',tenant:A,workspace:WS});
}
after(async()=>{await api?.close();await idp?.stop();});

const getSteps=(id:string,query='',token:string|null=tokenAna)=>fetch(`http://127.0.0.1:${port}/v1/agent-invocations/${id}/steps${query}`,{headers:token?{authorization:`Bearer ${token}`}:{}});
async function withObjectStep(){
  const object=await readRef(w,ana(),'delivery:ENT-01'),resource={...object.resource,version:`r${object.revision}`};
  const a=await agent({tools:[{name:'object',maxCalls:2}]}),c=await conversation(a);
  let n=0;respond=p=>++n===1?{toolCalls:[{name:'object',arguments:{resource},title:'Ler entrega'}]}:answer(p);
  const receipt=await enqueue(a,c);await until(receipt.ref.id,['succeeded']);
  // The receipt only shows succeeded when the execution released the lease.
  for(const end=Date.now()+10000;(await tess.getInvocation(auth(),receipt.ref.id,ctx)).state!=='succeeded';)if(Date.now()>end)throw new Error('Lease didn\'t let go');else await sleep(20);
  return receipt.ref.id;
}

test('the owner reads the steps with label and detail; ?after= returns only the following; reading does not record anything',async()=>{
  const id=await withObjectStep();
  const before=(await events(id)).length;
  const response=await getSteps(id);assert.equal(response.status,200);assert.match(response.headers.get('cache-control')??'',/no-store/);
  const body=await response.json() as {invocation:{id:string};state:string;items:Array<{toolName:string;title:string;state:string;sources:string[];input:string}>;nextAfter:number};
  assert.equal(body.invocation.id,id);assert.equal(body.state,'succeeded');
  assert.equal(body.items.length,1);assert.equal(body.items[0]!.toolName,'object');assert.equal(body.items[0]!.title,'Ler entrega');assert.equal(body.items[0]!.state,'done');
  assert.ok(body.items[0]!.sources.length>0,'step cites the read source');assert.equal(body.nextAfter,1);
  const rest=await (await getSteps(id,'?after=1')).json() as {items:unknown[];nextAfter:number};assert.deepEqual(rest.items,[]);assert.equal(rest.nextAfter,1);
  assert.equal((await getSteps(id,'?after=x')).status,400);
  assert.equal((await events(id)).length,before,'read steps does not create event');
});

test('in progress the route reads the resumption point (step still without final response)',async()=>{
  await workers.stop();
  try{
    const a=await agent(),c=await conversation(a),receipt=await enqueue(a,c),id=receipt.ref.id;
    const body=await (await getSteps(id)).json() as {state:string;items:unknown[]};assert.equal(body.state,'queued');assert.deepEqual(body.items,[]);
  }finally{workers=startWorkers(tess,w.app,A,{leaseMs:700,heartbeatMs:100});}
});

test('the table of events save only references: no title, query or result of the step',async()=>{
  const id=await withObjectStep();
  const all=await events(id);assert.ok(all.length>=3,all.map(e=>e.kind).join(','));
  const text=JSON.stringify(all);
  for(const forbidden of ['Ler entrega','delivery:ENT-01','Resposta com fontes','"input"','"output"','"title"'])assert.ok(!text.includes(forbidden),`event without ${forbidden}`);
  for(const e of all){for(const v of Object.values(e.payload))assert.ok(typeof v!=='string'||v.length<=128);assert.deepEqual(Object.keys(e.payload).filter(k=>/title|input|output|text|answer|query|sql|content|detail/i.test(k)),[],`payload with references only: ${e.kind}`);}
});

test('another person and another tenant receive 404; no login is 401; nonexistent invocation is 404',async()=>{
  const id=await withObjectStep();
  assert.equal((await getSteps(id,'',tokenBia)).status,404);
  assert.equal((await getSteps(id,'',null)).status,401);
  assert.equal((await getSteps('invocacao-que-nao-existe')).status,404);
  await assert.rejects(tess.getSteps(auth(human('ana',B)),id,0,ctx),(error:unknown)=>error instanceof Refusal&&error.status===404);
  await assert.rejects(tess.getSteps(auth(human('bia')),id,0,ctx),(error:unknown)=>error instanceof Refusal&&[403,404].includes(error.status));
  assert.equal((await getSteps(id)).status,200);
});

test('access to the revoked invocation: 404 without exposing the steps',async()=>{
  const id=await withObjectStep();
  const grant=(expiresAt?:Date)=>w.rule(A,{policyId:'ana-agent-invocation',subject:{kind:'human',id:'ana'},resource:{kind:'agent-invocation'},operations:['create','write','read','invoke'],...(expiresAt?{expiresAt}:{})});
  await grant(new Date(0));
  try{const r=await getSteps(id);assert.equal(r.status,404);assert.ok(!(await r.text()).includes('Ler entrega'));}finally{await grant();}
  assert.equal((await getSteps(id)).status,200);
});

test('repealed font disappears from detail: step returns only with title and state',async()=>{
  const id=await withObjectStep();
  const ok=await tess.getSteps(auth(),id,0,ctx);assert.notEqual(ok.items[0]!.input,'Not available');
  // Repeats reading of the type of object that the step read (ana is planner).
  await w.rule(A,{policyId:'planners-delivery-read',subject:{kind:'group',id:'planners'},resource:{kind:'object-type',id:'delivery'},operations:['read'],allowedColumns:[],expiresAt:new Date(0)});
  const hidden=await tess.getSteps(auth(),id,0,ctx);
  assert.equal(hidden.items.length,1);assert.equal(hidden.items[0]!.title,'Ler entrega');
  assert.equal(hidden.items[0]!.input,'Not available');assert.equal(hidden.items[0]!.output,'Not available');assert.deepEqual(hidden.items[0]!.sources,[]);
  assert.ok(!('found' in hidden.items[0]!)&&!('table' in hidden.items[0]!));
});

test('no unexpected server errors',()=>{assert.deepEqual(unexpected,[]);});
