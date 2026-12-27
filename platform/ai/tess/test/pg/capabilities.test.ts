// DAT-176 T4: capacity catalog connected to Tess. Each pilot's capability is proven in the three model calling modes:
// native OpenAI (canary chat completions with tools), native Anthropic (canary Messages API) and local JSON (llama-local, no tools).
// Negatives by capacity: no right does not appear; requested even so, refusal without effect; disabled becomes invisible; revoked in the middle valley at the time;
// invalid arguments are rejected before handler; partial stream argument does not execute. No real call to provider.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { createModelRouter,createLlamaTransport,createCloudTransport } from '@datacube/ai-router';
import type { WithScope } from '@datacube/ai-router';
import { canary,labEgress } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import { unwrap } from '@datacube/catalog';
import type { Conversation,ResourceRef } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { createTessService, UNAVAILABLE_ANSWER } from '../../src/index.ts';
import type { TessService } from '../../src/index.ts';
import { capabilityEvidence,eligible,listCapabilities,loadCapabilityCatalog,readActivation,writeActivation,installedHandlers } from '../../src/capabilities.ts';
import {capabilityNeeds} from '../../src/token-scope.ts';
import type { CapabilityPorts } from '../../src/capabilities.ts';
import { createLiveBus } from '../../src/live-bus.ts';
import { A,WS,buildWorld,identityOf,ctx } from '../../../../queries/test/pg/world.ts';
import type { QueriesWorld } from '../../../../queries/test/pg/world.ts';
import { startWorkers } from './workers.ts';
import type { Workers } from './workers.ts';

type Kind='openai'|'anthropic'|'local';
type Turn={raw?:string;answer?:string;citations?:string[];toolCalls?:Array<{name:string;arguments:unknown}>;cut?:boolean};
let w:QueriesWorld,tess:TessService,workers:Workers,router:ReturnType<typeof createModelRouter>;
const canaries={} as Record<Kind,Canary>;
let script:Array<(p:Record<string,any>)=>Turn>=[];
let seen:Array<{kind:Kind;p:Record<string,any>}>=[];
let stop=false,policyVersion=1;
const ports={runs:0,attempt:0,pipeline:0};
const catalog=loadCapabilityCatalog();
const sql=(text:string,params?:unknown[])=>w.app.withTenant(A,s=>s.query(text,params));
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const ana=()=>identityOf(A,'ana'),carol=()=>identityOf(A,'carol',{groups:[]});
const auth=(who=ana()):WithScope=>fn=>w.app.withTenant(A,session=>fn({session,identity:who}));
const ref=(kind:string,id:string,version='r1'):ResourceRef=>({tenantId:A,workspaceId:WS,kind,id,version});
const budget={cpuMillis:1000,memoryBytes:1000000,timeoutSeconds:60,inputBytes:400000,outputBytes:32000,egressHosts:['127.0.0.1'],maxCalls:12};
const failedRun={ref:ref('run','run-1','1'),state:'failed',specDigest:'sha256:'+'0'.repeat(64),attemptIds:['att-1'],activeAttemptId:null,correlation:{},createdAt:'2026-10-30T10:00:00Z',revision:3,failure:{type:'x',title:'Query failed',status:422,code:'function_error',requestId:'r',retryable:false,details:[],message:'divisão por zero na coluna total'}};
const fakePorts:CapabilityPorts={
  runs:{
    resolve:async(_s,i,id)=>{ports.runs++;return i.principal.subjectId==='ana'&&id==='run-1'?failedRun as never:null;},
    attempt:async(_s,i,runId,attemptId)=>{ports.attempt++;return i.principal.subjectId==='ana'&&runId==='run-1'&&attemptId==='att-1'?{id:'att-1',runId:'run-1',number:1,state:'failed',lease:{},startedAt:'2026-10-30T10:00:01Z',partialArtifacts:[]} as never:null;},
  },
  pipelines:{version:async(_s,i,id,version)=>{ports.pipeline++;return i.principal.subjectId==='ana'&&id==='pipe-1'&&version==='1'?{ref:ref('pipeline','pipe-1','1'),digest:'sha256:'+'1'.repeat(64),steps:[{id:'limpar',kind:'sql',definition:ref('query','q1','1'),dependsOn:[],inputs:[],outputSchema:{columns:[{name:'a'}],schemaVersion:'1'}}],schedule:null,runtime:ref('runtime','rt','1'),state:'published',revision:1} as never:null;},},
};
const draft={title:'Painel proposto',pages:[{id:'pagina',title:'Resumo',widgets:[{id:'texto',title:'Objetivo',kind:'text',markdown:'Rascunho para revisão humana'}]}]};
const connection={name:'Origem proposta',driver:'postgresql',host:'db.example.invalid',port:5432,database:'exemplo',username:'leitor',password:{provider:'local',id:'secret-exemplo',revision:'1'}};
const call=(name:string,args:unknown)=>():Turn=>({toolCalls:[{name,arguments:args}]});
const context=(p:Record<string,any>)=>{const text=(p.messages as Array<{content:string}>).find(m=>m.content.startsWith('Contexto autorizado'))!.content;return JSON.parse(text.slice(text.indexOf('['),text.lastIndexOf(']')+1)) as Array<{source:{citationId:string}}>;};
const cite=(text:string)=>(p:Record<string,any>):Turn=>({answer:text,citations:context(p).map(e=>e.source.citationId)});
const flat=(p:Record<string,any>):string=>(p.messages as Array<{content:string}>).map(m=>m.content).join(' | ');
const toolNames=(p:Record<string,any>):string[]=>(p.tools??[]).map((t:any)=>t.function?.name??t.name);
const systemOf=(p:Record<string,any>):string=>String(p.system??p.messages[0].content);

/** Canary in the format of each provider. Always stream (the service has live bus). */
function serve(kind:Kind){
  return async(p:Record<string,any>,res:ServerResponse)=>{
    seen.push({kind,p});
    const turn:Turn=(script.shift()??((_p:Record<string,any>):Turn=>({answer:'fim',citations:[]})))(p);
    if(p.stream!==true){
      // Call without stream (the decision maker): JSON body in provider format.
      res.writeHead(200,{'content-type':'application/json'});
      const body=kind==='anthropic'?{content:[{type:'text',text:turn.raw??''}],stop_reason:'end_turn',usage:{input_tokens:10,output_tokens:5}}:{choices:[{index:0,message:{role:'assistant',content:turn.raw??''},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}};
      res.end(JSON.stringify(body));return;
    }
    res.writeHead(200,{'content-type':'text/event-stream'});
    let text=turn.raw??JSON.stringify(turn.answer!==undefined?{answer:turn.answer,citations:turn.citations??[]}:{toolCalls:turn.toolCalls});
    if(kind==='local'&&turn.cut)text=text.slice(0,Math.floor(text.length/2));
    const send=(o:unknown)=>res.write(`data: ${JSON.stringify(o)}\n\n`);
    if(kind==='anthropic'){
      const ev=(type:string,o:Record<string,unknown>)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,...o})}\n\n`);
      ev('message_start',{message:{usage:{input_tokens:10,output_tokens:1}}});
      if(turn.toolCalls)turn.toolCalls.forEach((c,index)=>{const json=JSON.stringify(c.arguments),cut=Math.floor(json.length/2);ev('content_block_start',{index,content_block:{type:'tool_use',id:`toolu_${index}`,name:c.name,input:{}}});ev('content_block_delta',{index,delta:{type:'input_json_delta',partial_json:json.slice(0,cut)}});if(!turn.cut)ev('content_block_delta',{index,delta:{type:'input_json_delta',partial_json:json.slice(cut)}});});
      else{ev('content_block_start',{index:0,content_block:{type:'text',text:''}});ev('content_block_delta',{index:0,delta:{type:'text_delta',text}});}
      if(turn.cut){res.end();return;}
      ev('message_delta',{delta:{stop_reason:turn.toolCalls?'tool_use':'end_turn'},usage:{output_tokens:5}});ev('message_stop',{});res.end();return;
    }
    if(kind==='openai'&&turn.toolCalls){
      turn.toolCalls.forEach((c,index)=>{const json=JSON.stringify(c.arguments),cut=Math.floor(json.length/2);send({choices:[{index:0,delta:{tool_calls:[{index,id:`call_${index}`,function:{name:c.name,arguments:json.slice(0,cut)}}]},finish_reason:null}]});if(!turn.cut)send({choices:[{index:0,delta:{tool_calls:[{index,function:{arguments:json.slice(cut)}}]},finish_reason:null}]});});
      if(turn.cut){res.end();return;}
      send({choices:[{index:0,delta:{},finish_reason:'tool_calls'}]});
    }else{
      send({choices:[{index:0,delta:{content:text},finish_reason:null}]});send({choices:[{index:0,delta:{},finish_reason:'stop'}]});
    }
    send({choices:[],usage:{prompt_tokens:10,completion_tokens:5}});res.end('data: [DONE]\n\n');
  };
}
const modelId=(kind:Kind)=>`model-${kind}`;
async function useMode(kind:Kind){
  await w.app.withTenant(A,async s=>{
    const current=unwrap(await router.getRoutingPolicy(s,ana(),'default',ctx));
    policyVersion=Number(current.ref.version.replace(/^\D*/,''))||policyVersion;
    unwrap(await router.reviseRoutingPolicy(s,ana(),'default',{id:'default',mode:'rules',allowedModels:[ref('model',modelId(kind),'v1')].map(r=>({...r})),regions:['lab'],retention:'none',externalContextAllowed:true,budgetUsd:'0',rules:{pinnedByMode:{ask:modelId(kind),explain:modelId(kind),act:modelId(kind)}}},Number(current.ref.version.replace(/^\D*/,'')),`rev-${randomUUID()}`,ctx));
  });
}
async function activate(ids:string[],decider=false){
  await w.app.withTenant(A,async s=>{const before=await readActivation(s,WS);await writeActivation(s,ana(),{active:ids.map(id=>({id,version:1})),...decider?{decider:true}:{}},before.version,`act-${randomUUID()}`,'req-act',catalog,fakePorts);});
}
async function ask(who=ana(),prompt='O que houve com o run run-1?',maxCalls=budget.maxCalls){
  const agent=await tess.defaultAgent(auth(who),ctx);
  const c=await tess.createConversation(auth(who),{agent:agent.agent},randomUUID(),ctx);
  const invocation=await tess.invoke(auth(who),'tess',{mode:'ask',conversation:c.ref,prompt,sources:[],budget:{...budget,maxCalls}},randomUUID(),c.revision,ctx);
  const conv:Conversation=await tess.getConversation(auth(who),c.ref.id,ctx);
  return {invocation,steps:conv.messages.at(-1)!.steps??[],conv};
}
const proposals=async():Promise<number>=>Number((await sql('SELECT count(*)::int AS n FROM tess.capability_proposals')).rows[0]!.n);
const reset=()=>{script=[];seen=[];ports.runs=ports.attempt=ports.pipeline=0;};
async function workerLoop(){while(!stop)await sleep(50);}

before(async()=>{
  w=await buildWorld();
  // No preference pattern is Ask first (DAT-296): these tests run in Auto-approve, like the person who chose this in Customizations.
  for(const subject of ['ana','carol'])await w.app.withTenant(A,s=>s.query("INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts,tess_approval_mode) VALUES($1,$2,$3,'system','en','UTC','locale','{}','auto')",[A,WS,subject]));
  for(const kind of ['openai','anthropic','local'] as Kind[])canaries[kind]=await canary(serve(kind));
  const egress=labEgress(Object.values(canaries).map(c=>c.port));
  const policy={versionKey:w.policyKey};
  router=createModelRouter({policy,db:w.app,transports:{hosted:createCloudTransport({egress,anthropicHosts:[`127.0.0.1:${canaries.anthropic.port}`]}),local:createLlamaTransport({egress})}});
  tess=createTessService({policy,router,catalog:w.catalog,queries:w.queries,live:createLiveBus(),capabilities:{ports:fakePorts}});
  workers=startWorkers(tess,w.app,A,{identityFor:async(_s:unknown,p:{subjectId:string;groups:string[]})=>identityOf(A,p.subjectId,{groups:p.groups}),leaseMs:600,heartbeatMs:100});
  await w.app.withTenant(A,async s=>{
    for(const who of ['ana','carol'])for(const kind of ['agent','conversation','model','model-invocation','agent-invocation','provider','routing-policy','memory'])
      await publishPolicy(s,adminContext(A,WS),{policyId:`${who}-${kind}-cap`,workspaceId:WS,subject:{kind:'human',id:who},resource:{kind},operations:['create','write','read','invoke']});
    // Ana uses all the tools; Carol only explain_pipeline (the right is by tool).
    await publishPolicy(s,adminContext(A,WS),{policyId:'ana-tool-cap',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'tool'},operations:['create','write','read','invoke']});
    await publishPolicy(s,adminContext(A,WS),{policyId:'carol-tool-pipeline',workspaceId:WS,subject:{kind:'human',id:'carol'},resource:{kind:'tool',id:'explain_pipeline'},operations:['invoke']});
    const providers:Record<Kind,ResourceRef>={} as never;
    for(const kind of ['openai','anthropic','local'] as Kind[]){
      const provider=unwrap(await router.createProvider(s,ana(),{id:`prov-${kind}`,kind:kind==='local'?'local':'hosted',endpoint:canaries[kind].endpoint,regions:['lab'],retention:'none',allowed:true},`prov-${kind}`,ctx));
      providers[kind]=provider.ref;
      unwrap(await router.createModel(s,ana(),{id:modelId(kind),provider:provider.ref,providerModelId:`synthetic-${kind}`,providerRevision:'fixed',reproducibility:'pinned',capabilities:['text'],contextTokens:200000,price:{currency:'USD',inputPerMillion:'0',outputPerMillion:'0',observedAt:'2026-10-23T00:00:00Z'},allowed:true},`model-${kind}`,ctx));
    }
    unwrap(await router.createRoutingPolicy(s,ana(),{id:'default',mode:'rules',allowedModels:[ref('model',modelId('openai'),'v1')],regions:['lab'],retention:'none',externalContextAllowed:true,budgetUsd:'0',rules:{pinnedByMode:{ask:modelId('openai'),explain:modelId('openai'),act:modelId('openai')}}},'policy',ctx));
  });
  void workerLoop();
});
after(async()=>{await workers?.stop();stop=true;await sleep(80);for(const c of Object.values(canaries))await c?.close();await w?.close();});

test('no workspace activation no capacity appears (merge does not activate anything); admin lists the catalog with availability',async()=>{
  reset();await useMode('openai');
  script=[cite('Não consigo ver o run.')];
  const {invocation}=await ask();
  assert.equal(invocation.state,'succeeded');
  assert.ok(!toolNames(seen[0]!.p).includes('discover_capabilities')&&!systemOf(seen[0]!.p).includes('CAPACIDADES ADICIONAIS'));
  assert.ok(toolNames(seen[0]!.p).includes('find_tables'),'the tools of always remain native');
  const listing=await w.app.withTenant(A,s=>listCapabilities(s,WS,catalog,fakePorts));
  assert.equal(listing.version,0);
  assert.deepEqual(listing.capabilities.map(c=>[c.id,c.available,c.active]).sort(),[['explain_pipeline',true,false],['propose_dashboard',true,false],['propose_database_connection',true,false],['propose_ingestion',true,false],['read_run',true,false],['read_run_attempt',true,false]]);
});

for(const kind of ['openai','anthropic','local'] as Kind[]){
  test(`${kind}: discovery in two steps and read run with structured failure; the version of the catalog is fixed at the resume point`,async()=>{
    reset();await useMode(kind);await activate(['read_run','read_run_attempt','explain_pipeline','propose_dashboard','propose_database_connection','propose_ingestion']);
    script=[call('discover_capabilities',{ids:['read_run','explain_pipeline']}),call('read_run',{runId:'run-1'}),cite('O run run-1 falhou: divisão por zero na coluna total. Não há log de stdout.')];
    const {invocation,steps}=await ask();
    assert.equal(invocation.state,'succeeded');
    assert.deepEqual(steps.map(s=>[s.toolName,s.state]),[['discover_capabilities','done'],['read_run','done']]);
    const first=seen[0]!.p,second=seen[1]!.p;
    // Step 1: just the index. Full schema will not go.
    assert.ok(systemOf(first).includes('read_run')&&systemOf(first).includes('CAPACIDADES ADICIONAIS'));
    // Language rule: reaches the system of all calls (native and JSON in the prompt), lastly, and without preference is worth the language of the last question.
    for(const call of seen)assert.match(systemOf(call.p).trimEnd().split('\n').at(-1)!,/^LANGUAGE RULE: write .* in Portuguese [(]pt[)]/);
    if(kind==='local'){assert.equal(first.tools,undefined);}
    else{assert.ok(toolNames(first).includes('discover_capabilities')&&!toolNames(first).includes('read_run'));}
    // Step 2: the complete schema of the chosen, and only of them.
    if(kind!=='local'){const names=toolNames(second);assert.ok(names.includes('read_run')&&names.includes('explain_pipeline')&&!names.includes('propose_dashboard'));}
    else assert.ok(flat(second).includes('"arguments"')&&flat(second).includes('runId'));
    assert.ok(flat(seen[2]!.p).includes('divisão por zero')&&flat(seen[2]!.p).includes('Não existe log'));
    assert.ok(ports.runs>=1,"the source is reread by the owner at each step (ACL now)");
    // Native mode marked in event; version and digest of catalog at resume point.
    const events=(await sql("SELECT payload FROM tess.invocation_events WHERE kind='model_completed' AND invocation_id=$1 ORDER BY seq",[invocation.ref.id])).rows.map(r=>r.payload);
    assert.deepEqual(events.map(e=>e.native),kind==='local'?[0,0,undefined]:[1,1,undefined]);
    const audit=(await sql("SELECT payload_digest FROM fundacao.audit WHERE operation='tess.tool' AND resource_id=$1",[invocation.ref.id])).rows;
    assert.ok(audit.length>=2);
  });

  test(`${kind}: try, pipeline and proposals (only register, never apply)`,async()=>{
    reset();await useMode(kind);await activate(['read_run_attempt','explain_pipeline','propose_dashboard','propose_database_connection','propose_ingestion']);
    const before=await proposals();
    script=[call('discover_capabilities',{ids:['read_run_attempt','explain_pipeline','propose_dashboard','propose_database_connection','propose_ingestion']}),
      ()=>({toolCalls:[{name:'read_run_attempt',arguments:{runId:'run-1',attemptId:'att-1'}},{name:'explain_pipeline',arguments:{pipelineId:'pipe-1',version:'1'}},{name:'propose_dashboard',arguments:draft}]}),
      call('propose_database_connection',connection),
      call('propose_ingestion',{connectionId:'conn-1',sourceSchema:'public',sourceTable:'pedidos',target:{catalog:'workspace',schema:'default',table:'pedidos'},mode:'full'}),
      cite('Registrei as propostas; a pessoa precisa aprovar.')];
    const {invocation,steps}=await ask(ana(),'Explique o pipeline e proponha um painel');
    assert.equal(invocation.state,'succeeded');
    assert.deepEqual(steps.map(s=>s.state),['done','done','done','done','done','done']);
    assert.equal(await proposals(),before+3);
    const rows=(await sql("SELECT capability_id,state,input_digest,preview_digest FROM tess.capability_proposals WHERE invocation_id=$1 ORDER BY capability_id",[invocation.ref.id])).rows;
    assert.deepEqual(rows.map(r=>[r.capability_id,r.state]),[['propose_dashboard','proposed'],['propose_database_connection','proposed'],['propose_ingestion','proposed']]);
    assert.ok(rows.every(r=>/^sha256:[a-f0-9]{64}$/.test(r.input_digest)&&/^sha256:[a-f0-9]{64}$/.test(r.preview_digest)));
    assert.ok(flat(seen.at(-1)!.p).includes('"applied":false'));
    assert.ok(ports.pipeline>=1&&ports.attempt>=1);
  });

  test(`${kind}: capacity negatives (without right, requested even so, disabled, invalid argument, middle revocation)`,async()=>{
    // 1. Unrighted: Carol only has explain_pipeline. The discovery does not release it; ask read_run nevertheless refuses without effect.
    reset();await useMode(kind);await activate(['read_run','read_run_attempt','explain_pipeline','propose_dashboard','propose_database_connection','propose_ingestion']);
    script=[call('discover_capabilities',{ids:['read_run','explain_pipeline']}),call('read_run',{runId:'run-1'})];
    await assert.rejects(ask(carol()),{status:403});
    const index=systemOf(seen[0]!.p);
    assert.ok(index.includes('explain_pipeline')&&!/- read_run \(/.test(index)&&!/- propose_dashboard \(/.test(index),'Carol\'s index has only what she can');
    assert.ok(flat(seen[1]!.p).includes('"unavailable":["read_run"]'));
    assert.equal(ports.runs,0);
    // 2. Requested even without descobrir/sem in the list: refusal without effect.
    reset();
    const before=await proposals();
    script=[call('propose_dashboard',draft)];
    await assert.rejects(ask(),{status:403});
    assert.equal(await proposals(),before);
    // 3. Deactivated becomes invisible.
    reset();await activate(['explain_pipeline']);
    script=[call('read_run',{runId:'run-1'})];
    await assert.rejects(ask(),{status:403});
    assert.equal(ports.runs,0);
    reset();script=[cite('ok')];await ask();
    assert.ok(!systemOf(seen[0]!.p).includes('- read_run (')&&systemOf(seen[0]!.p).includes('- explain_pipeline ('));
    // 4. Invalid arguments: rejected before the handler (native and JSON go through the same schema validation).
    reset();await activate(['read_run','propose_database_connection']);
    for(const bad of [{runId:123},{runId:'run-1',extra:true},{}]){
      reset();script=[call('discover_capabilities',{ids:['read_run']}),call('read_run',bad)];
      await assert.rejects(ask(),{status:400});assert.equal(ports.runs,0);
    }
    // Text password in connection: schema only accepts SecretRef; nothing is saved.
    reset();const rows=await proposals();
    script=[call('discover_capabilities',{ids:['propose_database_connection']}),call('propose_database_connection',{...connection,password:'senha-em-texto'})];
    await assert.rejects(ask(),{status:400});assert.equal(await proposals(),rows);
    // 5. Repeal in the middle of the run is worth on time: the admin disables after discovery and before call.
    reset();await activate(['read_run']);
    script=[call('discover_capabilities',{ids:['read_run']}),()=>{void 0;return {toolCalls:[{name:'read_run',arguments:{runId:'run-1'}}]};}];
    const original=script[1]!;
    script[1]=p=>{revokeNow=true;return original(p);};
    await assert.rejects(Promise.resolve().then(async()=>{const running=ask();while(!revokeNow)await sleep(5);await activate([]);return running;}),{status:403});
    revokeNow=false;
    assert.equal(ports.runs,0);
  });

  test(`${kind}: partial stream argument (severe call) does not execute`,async()=>{
    reset();await useMode(kind);await activate(['read_run','propose_dashboard']);
    const before=await proposals();
    script=[call('discover_capabilities',{ids:['propose_dashboard']}),()=>({toolCalls:[{name:'propose_dashboard',arguments:draft}],cut:true})];
    // Native: the stream cut fails the attack; local JSON: the truncated text is invalid prose and wins at most a new attempt. In no case does anything perform.
    await ask().catch(()=>undefined);
    assert.equal(await proposals(),before);
    assert.equal(ports.runs,0);
  });
}
let revokeNow=false;

test('rollback and fixed version: fixed version which the catalogue now does not declare compatible disappear; the compatible version continues',async()=>{
  reset();await activate(['read_run']);
  const scopeFor=<T>(fn:(scope:{session:any;identity:any})=>Promise<T>)=>w.app.withTenant(A,session=>fn({session,identity:ana()}));
  const base={catalog,ports:fakePorts,policy:{versionKey:w.policyKey},ctx,calls:new Map<string,number>(),budgetLeft:5,stepsLeft:5,enforceBudget:true};
  const ids=async(pinVersion:number,cat=catalog)=>(await scopeFor(scope=>eligible({...base,catalog:cat,scope,pin:{digest:cat.digest,versions:{read_run:pinVersion},selected:[]}}))).map(e=>e.id);
  assert.deepEqual(await ids(1),['read_run']);
  // New catalogue (v2) that only understands v2: the run fixed on v1 loses the capacity ("disables the new one"); the one fixed on v2 uses.
  const v2={...catalog,digest:'sha256:'+'2'.repeat(64),entries:catalog.entries.map(e=>e.id==='read_run'?{...e,version:2,compatibleVersions:[2],handler:{...e.handler,version:2}}:e)};
  assert.deepEqual(await ids(1,v2),[]);
  // v2 compatible with v1 (even schema): the run fixed on v1 follows with the v1 handler installed.
  const both={...v2,entries:v2.entries.map(e=>e.id==='read_run'?{...e,compatibleVersions:[1,2]}:e)};
  assert.deepEqual(await ids(1,both),['read_run'],'compatible: v1 handler is still installed and workspace activation is compatible');
  const only2=new Map([...installedHandlers].filter(([key])=>!key.endsWith('@1')));only2.set('tess.read_run@2',{...installedHandlers.get('tess.read_run@1')!,version:2});
  assert.deepEqual((await scopeFor(scope=>eligible({...base,catalog:both,scope,handlers:only2,pin:{digest:both.digest,versions:{read_run:1},selected:[]}}))).map(e=>e.id),[],'without the handler of the fixed version the capacity disappears');
  // Budget: without calls to the model or steps, nothing is offered; limit per tool exhausted as well.
  assert.deepEqual((await scopeFor(scope=>eligible({...base,scope,budgetLeft:0,pin:{digest:catalog.digest,versions:{read_run:1},selected:[]}}))).map(e=>e.id),[]);
  assert.deepEqual((await scopeFor(scope=>eligible({...base,scope,calls:new Map([['read_run',4]]),pin:{digest:catalog.digest,versions:{read_run:1},selected:[]}}))).map(e=>e.id),[]);
});

test('token scopes also limit offers and sources of run and pipeline reading capabilities',async()=>{
  reset();
  const ids = ['read_run', 'read_run_attempt', 'explain_pipeline'];
  await activate(ids);
  const tessOnly = { ...ctx, tokenScopes: [{ family: 'tess', access: 'write' as const }] };
  const foundation = { ...ctx, tokenScopes: [...tessOnly.tokenScopes, { family: 'fundacao', access: 'read' as const }] };
  const transformation = { ...ctx, tokenScopes: [...tessOnly.tokenScopes, { family: 'transformacao', access: 'read' as const }] };
  type ScopeContext = Parameters<typeof capabilityEvidence>[2];
  await auth()(async scope => {
    const base = { scope, catalog, ports: fakePorts, policy: { versionKey: w.policyKey }, calls: new Map<string, number>(), budgetLeft: 5, stepsLeft: 5, enforceBudget: true, pin: { digest: catalog.digest, versions: Object.fromEntries(ids.map(id => [id, 1])), selected: [] } };
    const offered = async (context: ScopeContext) => (await eligible({ ...base, ctx: context })).map(entry => entry.id).sort();
    assert.deepEqual(await offered(tessOnly), []);
    assert.deepEqual(await offered(foundation), ['read_run', 'read_run_attempt']);
    assert.deepEqual(await offered(transformation), ['explain_pipeline', 'read_run']);

    const evidence = (id: string, context: ScopeContext) => capabilityEvidence(fakePorts, scope, context, id);
    await assert.rejects(evidence('read_run:run-1:-', foundation), { status: 404 });
    await assert.rejects(evidence('read_run_attempt:run-1:att-1', transformation), { status: 404 });
    await assert.rejects(evidence('explain_pipeline:pipe-1:1', foundation), { status: 404 });
    assert.deepEqual(ports, { runs: 0, attempt: 0, pipeline: 0 });
    assert.equal((await evidence('read_run:run-1:run', foundation)).payload.runId, 'run-1');
    assert.equal((await evidence('read_run_attempt:run-1:att-1', foundation)).payload.attemptId, 'att-1');
    assert.equal((await evidence('explain_pipeline:pipe-1:1', transformation)).payload.pipelineId, 'pipe-1');
  });
});

test('DAT-303: proposal, MCP and connector require the family of destination from the token, in the offer and in the rereading',async()=>{
  reset();
  const ids=['propose_dashboard','propose_database_connection','propose_ingestion'];
  await activate(ids);
  const scoped=(...scopes:Array<[string,'read'|'write']>)=>({...ctx,tokenScopes:scopes.map(([family,access])=>({family,access}))});
  await auth()(async scope=>{
    const base={scope,catalog,ports:fakePorts,policy:{versionKey:w.policyKey},calls:new Map<string,number>(),budgetLeft:5,stepsLeft:5,enforceBudget:true,pin:{digest:catalog.digest,versions:Object.fromEntries(ids.map(id=>[id,1])),selected:[]}};
    const offered=async(context:Parameters<typeof capabilityEvidence>[2])=>(await eligible({...base,ctx:context})).map(e=>e.id).sort();
    assert.deepEqual(await offered(ctx),ids,'Person session does not change');
    assert.deepEqual(await offered(scoped(['tess','write'])),[]);
    assert.deepEqual(await offered(scoped(['tess','write'],['aplicacoes','read'],['dados','read'])),[],'reading is not enough to propose');
    assert.deepEqual(await offered(scoped(['tess','write'],['aplicacoes','write'])),['propose_dashboard']);
    assert.deepEqual(await offered(scoped(['tess','write'],['dados','write'])),['propose_database_connection','propose_ingestion']);
    assert.deepEqual(await offered(scoped(['tess','read'],['dados','write'])),[],'propose also asks for writing on Tess');
  });
  const need=(entry:Parameters<typeof capabilityNeeds>[0])=>capabilityNeeds(entry).map(n=>`${n.family}:${n.access}`);
  assert.deepEqual(need({owner:'Connector',mode:'read',connector:{}}),['tess:write','dados:read']);
  assert.deepEqual(need({owner:'MCP',mode:'proposal-only',mcp:{}}),['tess:write','dados:write']);
  assert.deepEqual(need({owner:'Área nova',mode:'proposal-only'}),['tess:write','desconhecida:write'],'familyless owner is never released');
  // Rereading: The recorded proposal only goes back to the token that still reads the owner family.
  const id=`cprop-${randomUUID()}`;
  await sql("INSERT INTO tess.capability_proposals (tenant_id,workspace_id,proposal_id,capability_id,capability_version,catalog_digest,subject_id,invocation_id,idempotency_key,input,input_digest,preview_digest,summary) VALUES ($1,$2,$3::text,'propose_dashboard',1,$4::text,'ana','inv-303',$3::text,'{}'::jsonb,$4::text,$4::text,'Painel')",[A,WS,id,catalog.digest]);
  await auth()(async scope=>{
    const evidence=(source:string,context:Parameters<typeof capabilityEvidence>[2])=>capabilityEvidence(fakePorts,scope,context,source);
    await assert.rejects(evidence('propose:'+id,scoped(['tess','write'],['dados','read'])),{status:404});
    assert.equal((await evidence('propose:'+id,scoped(['tess','write'],['aplicacoes','read']))).payload.proposalId,id);
    assert.equal((await evidence('propose:'+id,ctx)).payload.proposalId,id);
  });
});

test('availability: without handler installed or without the owner port, the capacity becomes invisible and admin cannot turn it on',async()=>{
  const none=new Map<string,never>();
  const listing=await w.app.withTenant(A,s=>listCapabilities(s,WS,catalog,{},none));
  assert.ok(listing.capabilities.every(c=>!c.available&&c.unavailableReason==='handler_missing'));
  const noPipelines=await w.app.withTenant(A,s=>listCapabilities(s,WS,catalog,{runs:fakePorts.runs!}));
  assert.deepEqual(noPipelines.capabilities.filter(c=>!c.available).map(c=>[c.id,c.unavailableReason]),[['explain_pipeline','port_missing']]);
  await assert.rejects(w.app.withTenant(A,async s=>writeActivation(s,ana(),{active:[{id:'explain_pipeline',version:1}]},(await readActivation(s,WS)).version,`x-${randomUUID()}`,'req-x',catalog,{runs:fakePorts.runs!})),{status:422});
  await assert.rejects(w.app.withTenant(A,async s=>writeActivation(s,ana(),{active:[{id:'read_run',version:9}]},(await readActivation(s,WS)).version,`y-${randomUUID()}`,'req-y',catalog,fakePorts)),{status:400});
});

test('activation: immutable version with If-Match, idempotence and antes/depois track',async()=>{
  const key=`k-${randomUUID()}`;
  const first=await w.app.withTenant(A,async s=>{const v=(await readActivation(s,WS)).version;return {v,out:await writeActivation(s,ana(),{active:[{id:'read_run',version:1}]},v,key,'req-1',catalog,fakePorts)};});
  const replay=await w.app.withTenant(A,s=>writeActivation(s,ana(),{active:[{id:'read_run',version:1}]},first.v,key,'req-1',catalog,fakePorts));
  assert.deepEqual(replay,first.out);
  await assert.rejects(w.app.withTenant(A,s=>writeActivation(s,ana(),{active:[]},first.v,`z-${randomUUID()}`,'req-z',catalog,fakePorts)),{status:409});
  const trail=(await sql("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation='tess.capabilities.write' AND decision='allowed'")).rows[0]!.n;
  assert.ok(trail>=1);
});

for(const kind of ['openai','anthropic','local'] as Kind[]){
  test(`${kind}: Decider (T4.4) obsolete (ADR-27): on or off, no extra call and flow is the same`,async()=>{
    for(const on of [false,true]){
      reset();await useMode(kind);await activate(['read_run','explain_pipeline'],on);
      script=[call('discover_capabilities',{ids:['read_run']}),call('read_run',{runId:'run-1'}),cite('O run falhou: divisão por zero.')];
      const {invocation,steps}=await ask();
      assert.equal(invocation.state,'succeeded');
      assert.ok(!systemOf(seen[0]!.p).includes('seletor'),'The first call is always Tess\'s');
      assert.equal(seen.length,3,'no extra call from the decision maker');
      assert.deepEqual(steps.map(s=>s.toolName),['discover_capabilities','read_run']);
      assert.equal(invocation.modelInvocations.length,3);
    }
  });
}

for(const kind of ['openai','local'] as Kind[]){
  test(`${kind}: Exhausted quota (nothing of the lot fits) leads to forced final response, no tools and no loop`,async()=>{
    reset();await useMode(kind);await activate(['read_run']);
    const four=()=>({toolCalls:[1,2,3,4].map(n=>({name:'policy_search',arguments:{query:`termo ${n}`}}))});
    script=[four,()=>({toolCalls:[{name:'policy_search',arguments:{query:'mais um'}}]}),cite('Respondo com o que há.')];
    const {invocation}=await ask();
    assert.equal(invocation.state,'succeeded');
    assert.equal(seen.length,3,'three calls to the model: no looping until the deadline');
    assert.equal(toolNames(seen[2]!.p).length,0,'forced call does not receive tools');
    assert.ok(flat(seen[2]!.p).includes('limites de uso de ferramentas'));
  });

  test(`${kind}: lot filling budget EXATAMENTE reserves the final response call (without 429)`,async()=>{
    reset();await useMode(kind);await activate(['read_run']);
    // maxCalls 4: The 1st call asks for 3 tools (1+3 = 4, exactly the limit). Before, the whole batch passed and the final answer hit the 429.
    script=[()=>({toolCalls:[1,2,3].map(n=>({name:'policy_search',arguments:{query:`termo ${n}`}}))}),cite('Respondo com o que há.')];
    const {invocation}=await ask(ana(),'O que houve com o run run-1?',4);
    assert.equal(invocation.state,'succeeded');
    assert.equal(seen.length,2,'two calls to the model: the batch and the final response');
    assert.ok(invocation.modelInvocations.length<=2);
  });

  test(`${kind}: model that only returns tools ends with deterministic answer in the question language, without 422 and without source`,async()=>{
    reset();await useMode(kind);await activate(['read_run']);
    const loop=()=>({toolCalls:[1,2,3].map(n=>({name:'policy_search',arguments:{query:`termo ${n}`}}))});
    script=Array.from({length:12},()=>loop);
    const pt=await ask(ana(),'O que aconteceu com a última execução do pipeline, por favor me mostre os detalhes?',4);
    assert.equal(pt.invocation.state,'succeeded');
    assert.match(pt.invocation.answer,/Os passos disponíveis para esta pergunta acabaram/);
    assert.deepEqual(pt.invocation.citations,[]);
    assert.ok(seen.length<=4,'no call loop');
    reset();script=Array.from({length:12},()=>loop);
    const en=await ask(ana(),'What happened with the latest run, please show me the details?',4);
    assert.equal(en.invocation.state,'succeeded');
    assert.match(en.invocation.answer,/I ran out of steps for this question before writing the answer/);
  });

  test(`${kind}: ACL denied reading fails the step without overturning the invocation and without revealing detail`,async()=>{
    reset();await useMode(kind);await activate(['read_run']);
    script=[call('dataset',{resource:ref('dataset','dataset-que-a-pessoa-nao-ve','v1')}),cite('Não consegui ler esse dataset; respondo só com o que posso ver.')];
    const {invocation,steps}=await ask();
    assert.equal(invocation.state,'succeeded');
    assert.deepEqual(steps.map(s=>[s.toolName,s.state]),[['dataset','failed']]);
    assert.ok(!steps[0]!.output!.includes('dataset-que-a-pessoa-nao-ve'),'no name of the resource in the reason');
    assert.ok(flat(seen[1]!.p).includes('Sem acesso a este recurso'));
    // Tool outside agent continues to deny invocation.
    reset();script=[call('call_function',{functionId:'qualquer'})];
    await assert.rejects(ask(),{status:403});
  });

  test(`${kind}: Final answer with non-existent quote wins a new attempt; continuing, failure as before`,async()=>{
    reset();await useMode(kind);await activate(['read_run']);
    script=[()=>({answer:'Resposta com fonte inventada.',citations:['s-inventada']}),cite('Resposta corrigida, sem inventar.')];
    const {invocation}=await ask();
    assert.equal(invocation.state,'succeeded');assert.equal(seen.length,2);
    assert.ok(flat(seen[1]!.p).includes('citou fontes que não existem'));
    reset();
    script=[()=>({answer:'Fonte inventada.',citations:['s-x']}),()=>({answer:'Fonte inventada de novo.',citations:['s-y']})];
    await assert.rejects(ask(),{status:400});
  });
}

test('model response out of format (prose) wins a new attempt with orientation; persisting, failure as before',async()=>{
  reset();await useMode('local');await activate(['read_run']);
  script=[()=>({raw:'Claro! Vou procurar essas tabelas para você.'}),cite('Respondi no formato certo.')];
  const {invocation}=await ask();
  assert.equal(invocation.state,'succeeded');assert.equal(seen.length,2);
  assert.ok(flat(seen[1]!.p).includes('não estava no formato pedido'));
  reset();script=[()=>({raw:'Prosa de novo.'}),()=>({raw:'Mais prosa.'})];
  await assert.rejects(ask(),{status:400});
});

// DAT-176 T4 Part 2 (c): The result of a catalog capacity is citable source (reduced by the owner with the person's ACL); the quote rule does not change.
test('result of capacity becomes citable source; nonexistent citation remains prohibited; losing access hides source',async()=>{
  reset();await useMode('openai');await activate(['read_run','explain_pipeline','propose_dashboard']);
  script=[call('discover_capabilities',{ids:['read_run','explain_pipeline','propose_dashboard']}),
    ()=>({toolCalls:[{name:'read_run',arguments:{runId:'run-1'}},{name:'explain_pipeline',arguments:{pipelineId:'pipe-1',version:'1'}},{name:'propose_dashboard',arguments:draft}]}),
    cite('O run run-1 falhou; o pipeline tem passos; deixei uma proposta de painel para aprovar.')];
  const {invocation,steps,conv}=await ask();
  assert.equal(invocation.state,'succeeded');
  const capSources=invocation.sources.filter(s=>s.resource.kind==='capability-result');
  assert.deepEqual(capSources.map(s=>s.resource.id.split(':')[0]).sort(),['explain_pipeline','propose','read_run']);
  assert.ok(capSources.every(s=>invocation.citations.includes(s.citationId)&&s.kind==='document'&&/^sha256:[a-f0-9]{64}$/.test(s.contentDigest)));
  // The step card brings the font and the model receives the citationId in the result.
  assert.ok(steps.filter(s=>['read_run','explain_pipeline','propose_dashboard'].includes(s.toolName!)).every(s=>s.sources.length===1));
  assert.ok(flat(seen.at(-1)!.p).includes('citationId'));
  // Same rule of quote: id that does not exist in the context fails (and the new attempt does not escape).
  reset();
  script=[call('discover_capabilities',{ids:['read_run']}),call('read_run',{runId:'run-1'}),()=>({answer:'O run falhou.',citations:['s-inventada']}),()=>({answer:'O run falhou.',citations:['s-inventada']})];
  await assert.rejects(ask(),{status:400});
  // (d) Invocation that failed continues with calls to the registered model (cost measured by provider tokens, never zero for lack of receipt).
  const failedId=(await sql("SELECT invocation_id FROM tess.agent_invocations WHERE state='failed' ORDER BY queued_at DESC LIMIT 1")).rows[0]!.invocation_id as string;
  const failedSteps=await tess.getSteps(auth(),failedId,0,ctx);
  assert.ok((failedSteps.modelInvocations?.length??0)>=3,'discovery, tool and response (more to new attempt)');
  // Without mentioning anything even if there is the result in context: it also fails as before.
  reset();
  script=[call('discover_capabilities',{ids:['read_run']}),call('read_run',{runId:'run-1'}),()=>({answer:'O run falhou.',citations:[]}),()=>({answer:'O run falhou.',citations:[]})];
  await assert.rejects(ask(),{status:400});
  // Lost access: the source saved in the conversation ceases to be readable (ACL now, never what was recorded).
  const original=fakePorts.runs!.resolve;
  fakePorts.runs!.resolve=async()=>null;
  try{
    // DAT-291: the conversation opens, but the answer that used the source does not appear anywhere (text, steps, fonts or summary).
    const closed=await tess.getConversation(auth(),conv.ref.id,ctx),answer=closed.messages.at(-1)!;
    assert.equal(answer.unavailable,true);assert.equal(answer.content,UNAVAILABLE_ANSWER);assert.deepEqual(answer.sources,[]);assert.equal(answer.steps,undefined);assert.equal(closed.summary,undefined);
    const patched=await tess.patchConversation(auth(),conv.ref.id,{pinned:true},closed.revision,ctx);assert.equal(patched.messages.at(-1)!.content,UNAVAILABLE_ANSWER);
    assert.equal((await tess.listConversationMessages(auth(),conv.ref.id,{},ctx)).items.at(-1)!.content,UNAVAILABLE_ANSWER);
  }finally{fakePorts.runs!.resolve=original;}
  assert.equal((await tess.getConversation(auth(),conv.ref.id,ctx)).messages.length,2);
});

for(const kind of ['openai','local'] as Kind[])for(const [prompt,rule,hint] of [['What happened with run run-1?','English (en)','Reply in English.'],['¿Qué pasó con el run run-1 y por qué falló?','Spanish (es)','Responde en español.']] as const){
  test(`language (${kind}): asks "${prompt.slice(0,12)}..." — the server detects the language and the short instruction goes in the question, in context, in messages after the tools and at the end of the system`,async()=>{
    reset();await useMode(kind);await activate(['read_run','read_run_attempt','explain_pipeline','propose_dashboard','propose_database_connection','propose_ingestion']);
    script=[call('discover_capabilities',{ids:['read_run','explain_pipeline']}),call('read_run',{runId:'run-1'}),cite('O run run-1 falhou: divisão por zero na coluna total. Não há log de stdout.')];
    const {invocation}=await ask(ana(),prompt);
    assert.equal(invocation.state,'succeeded');
    assert.ok(seen.length>=3);
    for(const call of seen){
      const messages=call.p.messages as Array<{role:string;content:string}>;
      assert.ok(messages.at(-1)!.content.endsWith(hint),'the last message ends with short instruction');
      assert.ok(systemOf(call.p).trimEnd().split('\n').at(-1)!.includes(rule),'system ends with language rule');
    }
    const afterTool=(seen[2]!.p.messages as Array<{content:string}>).filter(m=>m.content.startsWith('Resultado de'));
    assert.ok(afterTool.length>0&&afterTool.every(m=>m.content.endsWith(hint)),'tool result with instruction');
    assert.ok((seen[0]!.p.messages as Array<{content:string}>).some(m=>m.content.startsWith(prompt)&&m.content.endsWith(hint)),'the person\'s question also leads to instruction');
  });
}
