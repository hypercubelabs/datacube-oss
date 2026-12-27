// Tess Global answers questions about data (DAT-48): find_tables and run_sql through the catalog and queries/runs owner doors, with the identity of the person.
// False loopback model; run is admitted to the truth and completed by a test worker (claim + commit), such as dispatcher.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createModelRouter,createLlamaTransport } from '@datacube/ai-router';
import type { WithScope } from '@datacube/ai-router';
import { canary,chatReply,reply,labEgress } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import { unwrap } from '@datacube/catalog';
import { digest } from '@datacube/contracts-ts';
import type { Conversation,ResourceRef,TessAgentVersion } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { adminContext,testBudget } from '@datacube/runs/testing';
import { createTessService,createSemanticService,UNAVAILABLE_ANSWER } from '../../src/index.ts';
import type { TessService } from '../../src/index.ts';
import { InjectedCrash } from '../../src/index.ts';
import { startWorkers } from './workers.ts';
import type { Workers } from './workers.ts';
import { defaultAgentSpec,legacyDefaultInstructions } from '../../src/global.ts';
import { A,WS,buildWorld,identityOf,worker,ordersSchema,ctx } from '../../../../queries/test/pg/world.ts';
import type { QueriesWorld } from '../../../../queries/test/pg/world.ts';

let w:QueriesWorld,tess:TessService,destination:Canary,datasetId:string,workers:Workers;
let crashAt:string|undefined;
const knobs:{executionMs?:number;queueCapMs?:number;reserveMs?:number}={};
let dynamic:((p:Record<string,unknown>)=>unknown)|undefined;
// shortSession (ms): Each reassembled identity is worth only that time (simulates short token/sess; undefined = 1 h pattern.
let shortSession:number|undefined;
const identityFor=async(_s:unknown,p:{subjectId:string;groups:string[]})=>{const id=identityOf(A,p.subjectId,{groups:p.groups});if(shortSession!==undefined)id.principal.sessionExpiresAt=new Date(Date.now()+shortSession).toISOString();return id;};
let script:Array<(p:Record<string,unknown>)=>unknown>=[];
let seen:Array<Record<string,unknown>>=[];
let workerOn=true,stop=false;
const ana=()=>identityOf(A,'ana'),carol=()=>identityOf(A,'carol',{groups:[]});
const auth=(who=ana()):WithScope=>fn=>w.app.withTenant(A,session=>fn({session,identity:who}));
const ref=(kind:string,id:string,version='r1'):ResourceRef=>({tenantId:A,workspaceId:WS,kind,id,version});
const budget={cpuMillis:1000,memoryBytes:1000000,timeoutSeconds:60,inputBytes:400000,outputBytes:32000,egressHosts:['127.0.0.1'],maxCalls:12};
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const context=(p:Record<string,unknown>)=>{const messages=p.messages as Array<{content:string}>;const text=messages.at(-1)!.content;return JSON.parse(text.slice(text.indexOf('['),text.lastIndexOf(']')+1)) as Array<{source:{citationId:string}}>;};
const cite=(p:Record<string,unknown>,text:string)=>({answer:text,citations:context(p).map(e=>e.source.citationId)});
const call=(name:string,args:Record<string,unknown>)=>()=>({toolCalls:[{name,arguments:args}]});
const sql='SELECT COUNT(*) AS total_pedidos FROM workspace.default.pedidos';
const runs=async():Promise<number>=>(await w.app.withTenant(A,s=>s.query('SELECT count(*)::int AS n FROM fundacao.runs'))).rows[0]!.n;
async function ask(who=ana(),prompt='Quantos pedidos existem na tabela workspace.default.pedidos?',extra:Record<string,unknown>={},conversationId?:Conversation,requestCtx:Parameters<typeof tess.invoke>[5]=ctx){
  const agent=await tess.defaultAgent(auth(who),ctx);
  const c=conversationId??await tess.createConversation(auth(who),{agent:agent.agent},randomUUID(),ctx);
  const invocation=await tess.invoke(auth(who),'tess',{mode:'ask',conversation:c.ref,prompt,sources:[],budget,...extra},randomUUID(),c.revision,requestCtx);
  const conv=await tess.getConversation(auth(who),c.ref.id,ctx);
  return {invocation,steps:conv.messages.at(-1)!.steps??[],conv};
}
async function workerLoop(){
  while(!stop){
    if(!workerOn){await sleep(30);continue;}
    const claim=await w.runs.claim(A,worker).catch(()=>null);
    if(!claim){await sleep(30);continue;}
    const runId=claim.run.ref.id;
    await w.app.withTenant(A,s=>w.runs.runs.heartbeat(s,worker,WS,runId,claim.attempt.lease));
    const attachment={columns:[{name:'total_pedidos',type:'integer',nullable:true}],rows:[['3']]},validated=digest(attachment);
    await w.app.withTenant(A,s=>w.runs.runs.commit(s,worker,WS,runId,{dataset:{tenantId:A,workspaceId:WS,kind:'run',id:runId,version:'1'},expectedSnapshotId:null,newSnapshotId:claim.attempt.id,metadataDigest:validated,runId,attemptId:claim.attempt.id,fencingToken:claim.attempt.lease.fencingToken,idempotencyKey:`commit-${claim.attempt.id}`,validatedOutputDigest:validated},{key:`commit-${claim.attempt.id}`,requestId:'req-commit',attachment}));
  }
}
before(async()=>{
  w=await buildWorld();
  // No preference pattern is Ask first (DAT-296): these tests run in Auto-approve, like the person who chose this in Customizations.
  for(const subject of ['ana','carol'])await w.app.withTenant(A,s=>s.query("INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts,tess_approval_mode) VALUES($1,$2,$3,'system','en','UTC','locale','{}','auto')",[A,WS,subject]));
  datasetId=(await w.dataset(A,'Pedidos',ordersSchema)).id;
  await w.allow(A,[{id:datasetId,columns:['id','region','amount']}]);
  await w.app.withTenant(A,async s=>{
    await w.catalog.ensureDefaultNamespaces(s,WS,{principal:ana().principal,requestId:'ns'});
    await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'pedidos',datasetId,createdBy:'admin',now:w.clock.current});
  });
  destination=await canary(async(p,res)=>{seen.push(p);const next=dynamic??script.shift();reply(res,chatReply(JSON.stringify(next?next(p):{answer:'fim',citations:[]})));});
  const policy={versionKey:w.policyKey};
  const router=createModelRouter({policy,db:w.app,transports:{local:createLlamaTransport({egress:labEgress([destination.port])})}});
  tess=createTessService({policy,router,computeWait:knobs,semanticPickupMs:400,semantic:createSemanticService({source:{async expand(){return [];},async revalidate(){return null;}},policy,cursorKey:w.policyKey,modelDigest:digest('sem-test')}),catalog:w.catalog,queries:w.queries,runs:{getRun:(se,id,runId,c)=>w.runs.runs.getRun(se,id,runId,c),cancelRun:async(se,id,runId,c)=>{const read=await w.runs.runs.getRun(se,id,runId,c);if(!read.ok)return;const rev=read.value.revision;await w.runs.runs.cancel(se,id,runId,{reason:'user',expectedRevision:rev},{...c,key:`tess-cancel-${runId}`,ifMatch:rev});}},
    faults:point=>{if(crashAt===point){crashAt=undefined;throw new InjectedCrash(point);}}});
  workers=startWorkers(tess,w.app,A,{identityFor,leaseMs:600,heartbeatMs:100});
  await w.app.withTenant(A,async s=>{
    for(const who of ['ana','carol'])for(const kind of ['agent','conversation','tool','model','model-invocation','agent-invocation','provider','routing-policy','memory'])
      await publishPolicy(s,adminContext(A,WS),{policyId:`${who}-${kind}-dt`,workspaceId:WS,subject:{kind:'human',id:who},resource:{kind},operations:['create','write','read','invoke']});
    // Catalog and layout readable for both people; only the table dataset distinguishes who can read lines.
    for(const who of ['ana','carol'])for(const kind of ['catalog','schema'])await publishPolicy(s,adminContext(A,WS),{policyId:`${who}-${kind}-ns`,workspaceId:WS,subject:{kind:'human',id:who},resource:{kind},operations:['read']});
    const provider=unwrap(await router.createProvider(s,ana(),{id:'local',kind:'local',endpoint:destination.endpoint,regions:['lab'],retention:'none',allowed:true},'provider',ctx));
    const model=unwrap(await router.createModel(s,ana(),{id:'model',provider:provider.ref,providerModelId:'synthetic-test',providerRevision:'fixed',reproducibility:'pinned',capabilities:['text'],contextTokens:200000,price:{currency:'USD',inputPerMillion:'0',outputPerMillion:'0',observedAt:'2026-10-23T00:00:00Z'},allowed:true},'model',ctx));
    unwrap(await router.createRoutingPolicy(s,ana(),{id:'default',mode:'rules',allowedModels:[model.ref],regions:['lab'],retention:'none',externalContextAllowed:false,budgetUsd:'0',rules:{pinnedByMode:{ask:'model',explain:'model',act:'model'}}},'policy',ctx));
    // Old installation: the default agent with only the first version (without find_tables/run_sql).
    const old={...defaultAgentSpec(),instructions:legacyDefaultInstructions,tools:defaultAgentSpec().tools.filter(t=>t.name!=='find_tables'&&t.name!=='run_sql')};
    await s.query('INSERT INTO tess.agents(tenant_id,workspace_id,agent_id,revision,body) VALUES($1,$2,$3,1,$4)',[s.tenantId,WS,'tess',{ref:ref('agent','tess','r1'),spec:old,instructionsDigest:digest(old.instructions)}]);
  });
  void workerLoop();
});
after(async()=>{await workers?.stop();stop=true;await sleep(80);await destination?.close();await w?.close();});

test('question → find_tables → run_sql with real run of the owner → answer quoting the table; old agent is updated without missing the conversation',async()=>{
  // Chat created in the old version (r1) of the default agent: continues and starts using the latest version.
  const old=await tess.createConversation(auth(),{agent:ref('agent','tess','r1')},randomUUID(),ctx);
  script=[call('find_tables',{query:'pedidos'}),call('run_sql',{sql}),p=>cite(p,'Existem 3 pedidos em workspace.default.pedidos.')];seen=[];
  const {invocation,steps,conv}=await ask(ana(),undefined,{},old);
  assert.equal(invocation.state,'succeeded');
  assert.equal(conv.messages.at(-1)!.content,'Existem 3 pedidos em workspace.default.pedidos.');
  assert.ok(invocation.citations.length>0&&invocation.sources.some(s=>s.resource.id===datasetId));
  // Steps recorded to the screen.
  const [found,run]=steps;
  assert.deepEqual([found!.toolName,found!.kind,found!.state,found!.title],['find_tables','search','done','Found assets']);
  assert.deepEqual(found!.found,['workspace.default.pedidos']);
  assert.deepEqual([run!.toolName,run!.kind,run!.state,run!.input,run!.output],['run_sql','tool','done',sql,'1 row']);
  assert.deepEqual(run!.table!.columns,['total_pedidos']);assert.deepEqual(run!.table!.rows,[['3']]);assert.equal(run!.table!.total,1);assert.equal(run!.table!.truncated,false);
  assert.deepEqual(run!.found,['workspace.default.pedidos']);
  // The model received the exact format and the actual colunas/resultado.
  const system=(seen[0]!.messages as Array<{content:string}>)[0]!.content;
  for(const text of ['"name"','run_sql','find_tables','"sql"','toolCalls','citations'])assert.ok(system.includes(text),text);
  assert.ok(JSON.stringify(seen[1]!.messages).includes('datasetRef')&&JSON.stringify(seen[1]!.messages).includes('workspace.default.pedidos'));
  const text=(i:number)=>(seen[i]!.messages as Array<{content:string}>).map(m=>m.content).join(' ');assert.ok(text(2).includes('"total":1')&&text(2).includes('[["3"]]'));
  // Default agent version updated in new revision, without deleting the previous one and without repeating.
  const revisions=(await w.app.withTenant(A,s=>s.query<{revision:number;body:TessAgentVersion}>("SELECT revision,body FROM tess.agents WHERE agent_id='tess' ORDER BY revision"))).rows;
  assert.deepEqual(revisions.map(r=>r.revision),[1,2]);
  assert.ok(revisions[1]!.body.spec.tools.some(t=>t.name==='run_sql')&&!revisions[0]!.body.spec.tools.some(t=>t.name==='run_sql'));
});

test('DAT-303 run_sql requires the same writing in Transformation and Typed Entry Foundation',async()=>{
  const base=[{family:'tess',access:'write'},{family:'dados',access:'read'}] as const;
  const transform={family:'transformacao',access:'write'} as const;
  const foundation={family:'fundacao',access:'write'} as const;
  const before=await runs();
  for(const [partial,missing] of [[transform,'fundacao'],[foundation,'transformacao']] as const){
    script=[call('run_sql',{sql}),()=>({answer:'A execução não foi autorizada.',citations:[]})];
    const {steps}=await ask(ana(),undefined,{},undefined,{...ctx,tokenScopes:[...base,partial]});
    assert.equal(steps[0]?.state,'failed');
    assert.match(steps[0]?.output??'',new RegExp(`no ${missing} write access`));
    assert.equal(await runs(),before);
  }

  script=[call('run_sql',{sql}),p=>cite(p,'Existem 3 pedidos em workspace.default.pedidos.')];
  const {steps}=await ask(ana(),undefined,{},undefined,{...ctx,tokenScopes:[...base,transform,foundation]});
  assert.equal(steps[0]?.state,'done');
  assert.deepEqual(steps[0]?.table?.rows,[['3']]);
  assert.equal(await runs(),before+1);
});

test('SQL writing is refused before any run; the step fails legibly and the conversation follows',async()=>{
  const before=await runs();
  script=[call('run_sql',{sql:'DROP TABLE workspace.default.pedidos'}),call('run_sql',{sql:'SELECT 1; DELETE FROM workspace.default.pedidos'}),()=>({answer:'Não posso alterar dados; só leio.',citations:[]})];
  const {invocation,steps}=await ask();
  assert.equal(invocation.state,'succeeded');
  assert.deepEqual(steps.map(s=>[s.toolName,s.state]),[['run_sql','failed'],['run_sql','failed']]);
  assert.match(steps[0]!.output!,/Só leitura/);assert.equal(steps[0]!.table,undefined);
  assert.equal(await runs(),before);
});

test('person without table reading does not find or see lines',async()=>{
  const before=await runs();
  script=[call('find_tables',{query:'pedidos'}),call('run_sql',{sql}),()=>({answer:'Não encontrei a tabela.',citations:[]})];seen=[];
  const {invocation,steps}=await ask(carol());
  assert.equal(invocation.state,'succeeded');
  assert.equal(steps[0]!.output,'No tables found');assert.deepEqual(steps[0]!.found,[]);
  assert.equal(steps[1]!.state,'failed');assert.match(steps[1]!.output!,/não encontrada ou sem permissão/);assert.equal(steps[1]!.table,undefined);
  assert.ok(!JSON.stringify(seen).includes('"3"')&&!JSON.stringify(seen).includes(datasetId));
  assert.equal(await runs(),before);
});

test('run that does not end in time: step fails with readable text without invented result',async()=>{
  workerOn=false;
  try{
    const known=new Set((await w.app.withTenant(A,s=>s.query<{run_id:string}>('SELECT run_id FROM fundacao.runs'))).rows.map(r=>r.run_id));
    script=[call('run_sql',{sql}),p=>({answer:'A execução não terminou; não tenho o número.',citations:context(p).map(e=>e.source.citationId)})];seen=[];
    // The computer has already called (a worker takes the run and does not conclude): it is the deadline of EXECUTION that bursts. Run standing in line is the cold start (tests "cold break").
    let claiming=true;void (async()=>{for(let n=0;n<200&&claiming;n++){const got=await w.runs.claim(A,worker).catch(()=>null);if(got)return;await sleep(50);}})();
    const {invocation,steps,conv:firstConv}=await ask(ana(),undefined,{budget:{...budget,timeoutSeconds:4}});
    claiming=false;
    assert.equal(invocation.state,'succeeded');
    assert.equal(steps[0]!.state,'failed');assert.match(steps[0]!.output!,/não terminou no prazo e foi cancelada \(prazo esgotado\)/);assert.equal(steps[0]!.table,undefined);
    assert.ok(!/cancelamento da execução falhou/.test(steps[0]!.output!));
    assert.ok(JSON.stringify(seen.at(-1)!.messages).includes('prazo esgotado'));
    // DAT-213: Run does not get queued; it is cancelled on the same path as Stop.
    const fresh=(await w.app.withTenant(A,s=>s.query<{run_id:string;state:string}>('SELECT run_id, state FROM fundacao.runs'))).rows.filter(r=>!known.has(r.run_id));
    assert.equal(fresh.length,1);assert.ok(['canceled','cancel_requested'].includes(fresh[0]!.state),fresh[0]!.state);
    // Continuation in the same conversation, with the failed step in history: the new invocation cannot fail with invalid_schema before any tool (found in 8470).
    workerOn=true;script=[call('find_tables',{query:'pedidos'}),p=>cite(p,'Achei a tabela de pedidos.')];seen=[];
    const next=await ask(ana(),'Procure as tabelas de clientes, pedidos e funcionarios e me diga as colunas de cada uma.',{},firstConv);
    assert.equal(next.invocation.state,'succeeded');assert.equal(next.steps[0]!.toolName,'find_tables');
  }finally{
    workerOn=true;
    await sleep(800); // the worker concludes the pending run
  }
});
test('long wait for the computer (greater than the validity of the session) does not overturn the run_sql: identity is reassembled to each state query and a 401 never becomes billing error',async()=>{
  // Session 1.2 s and run stopped by ~3.5 s (pool "starting"): the identity of the start has already won when run ends. Each status query and reading the result remakes the identity.
  workerOn=false;shortSession=1200;
  try{
    script=[call('run_sql',{sql}),p=>cite(p,'Existem 3 pedidos em workspace.default.pedidos.')];seen=[];
    const pending=ask(ana(),undefined,{budget:{...budget,timeoutSeconds:60}});
    await sleep(3500);workerOn=true;
    const {invocation,steps}=await pending;
    assert.equal(invocation.state,'succeeded');
    assert.deepEqual([steps[0]!.toolName,steps[0]!.state,steps[0]!.output],['run_sql','done','1 row']);
    assert.ok(!JSON.stringify([steps,invocation.error??null]).match(/unauthenticated|401|cobran|billing|quota/i));
  }finally{shortSession=undefined;workerOn=true;await sleep(300);}
});
test('call title comes from model (pure text); invalid title falls on default label',async()=>{
  script=[()=>({toolCalls:[{name:'run_sql',title:'Count orders in pedidos table',arguments:{sql}}]}),()=>({toolCalls:[{name:'find_tables',title:'<b>x</b>',arguments:{query:'pedidos'}}]}),p=>cite(p,'Existem 3 pedidos.')];seen=[];
  const {invocation,steps}=await ask();
  assert.equal(invocation.state,'succeeded');
  assert.deepEqual(steps.map(s=>[s.toolName,s.title]),[['run_sql','Count orders in pedidos table'],['find_tables','Found assets']]);
  assert.match(String((seen[0]!.messages as Array<{content:string}>)[0]!.content),/"title"/);
});
test('every conversation with first completed answer wins short title: the model, if not the summary, or the question',async()=>{
  const provisional=/^\d{4}-\d{2}-\d{2} \d{2}_\d{2}_\d{2}$/;
  script=[p=>({...cite(p,'Existem 3 pedidos.'),title:'Total de pedidos'})];
  let r=await ask();assert.equal(r.conv.title,'Total de pedidos');assert.equal(r.conv.titleSource,'model');
  script=[p=>({...cite(p,'Existem 3 pedidos.'),summary:'Contagem de pedidos na tabela'})];
  r=await ask();assert.equal(r.conv.title,'Contagem de pedidos na tabela');
  script=[p=>cite(p,'Existem 3 pedidos.')];
  const long='Quantos pedidos existem na tabela workspace.default.pedidos e qual é o valor médio de cada um deles?';
  r=await ask(ana(),long);assert.ok(!provisional.test(r.conv.title!));assert.ok(r.conv.title!.length<=61&&r.conv.title!.startsWith('Quantos pedidos existem'));
  // Title given by the person is never exchanged.
  const agent=await tess.defaultAgent(auth(),ctx);const c=await tess.createConversation(auth(),{agent:agent.agent},randomUUID(),ctx);
  const renamed=await tess.patchConversation(auth(),c.ref.id,{title:'Meu título'},c.revision,ctx);
  script=[p=>({...cite(p,'Existem 3 pedidos.'),title:'Outro'})];
  r=await ask(ana(),undefined,{},renamed);assert.equal(r.conv.title,'Meu título');
});
test('the step appears as running in conversation while the tool runs and turns to the end',async()=>{
  workerOn=false;
  try{
    script=[()=>({toolCalls:[{name:'run_sql',title:'Count orders in pedidos table',arguments:{sql}}]}),p=>cite(p,'Existem 3 pedidos.')];seen=[];
    const agent=await tess.defaultAgent(auth(),ctx);
    const c=await tess.createConversation(auth(),{agent:agent.agent},randomUUID(),ctx);
    const done=tess.invoke(auth(),'tess',{mode:'ask',conversation:c.ref,prompt:'Quantos pedidos?',sources:[],budget,},randomUUID(),c.revision,ctx);
    let live;
    for(let n=0;n<100&&!live;n++){
      await sleep(50);
      const now=await tess.getConversation(auth(),c.ref.id,ctx);
      live=now.messages.at(-1)?.steps?.find(s=>s.state==='running');
    }
    assert.ok(live,'The running step has come to be recorded');
    assert.deepEqual([live.toolName,live.title],['run_sql','Count orders in pedidos table']);
    workerOn=true;
    const invocation=await done;
    assert.equal(invocation.state,'succeeded');
    const after=await tess.getConversation(auth(),c.ref.id,ctx);
    assert.deepEqual(after.messages.at(-1)!.steps!.map(s=>[s.toolName,s.state]),[['run_sql','done']]);
    assert.equal(after.messages.at(-1)!.content,'Existem 3 pedidos.');
  }finally{workerOn=true;await sleep(300);}
});

const eventsOf=async(id:string)=>(await w.app.withTenant(A,s=>s.query<{seq:string;kind:string;attempt:number;payload:Record<string,unknown>}>('SELECT seq,kind,attempt,payload FROM tess.invocation_events WHERE invocation_id=$1 ORDER BY seq',[id]))).rows;
const settled=async(id:string,states=['succeeded','failed','cancelled','effect_uncertain','awaiting_approval'])=>{for(let n=0;n<400;n++){const row=(await w.app.withTenant(A,s=>s.query<{state:string}>('SELECT state FROM tess.agent_invocations WHERE invocation_id=$1',[id]))).rows[0];if(row&&states.includes(row.state))return row.state;await sleep(25);}throw new Error('invocation not finished');};
test('drop at each point: another worker resumes after the lease and ends without duplicate run, with the same response',async()=>{
  const points=['after_claim','after_save:model_completed','after_save:step_started','before_remote','after_remote','after_save:step_completed','before_succeeded'];
  dynamic=p=>JSON.stringify(p).includes('Resultado de run_sql')?cite(p,'Existem 3 pedidos.'):{toolCalls:[{name:'run_sql',arguments:{sql}}]};
  try{
    for(const point of points){
      const before=await runs();crashAt=point;
      const agent=await tess.defaultAgent(auth(),ctx);const c=await tess.createConversation(auth(),{agent:agent.agent},randomUUID(),ctx);
      const receipt=await tess.enqueue(auth(),'tess',{mode:'ask',conversation:c.ref,prompt:'Quantos pedidos?',sources:[],budget},randomUUID(),c.revision,ctx);
      assert.equal(await settled(receipt.ref.id),'succeeded',point);
      const done=await tess.waitInvocation(auth(),receipt.ref.id,ctx,30000);
      assert.equal(done.result!.answer,'Existem 3 pedidos.',point);assert.ok(done.attempt>=2,`${point}: second attempt`);assert.equal(crashAt,undefined,`${point}: the fall happened`);
      assert.equal(await runs(),before+1,`${point}: exactly one run SQL`);
      const conv=await tess.getConversation(auth(),c.ref.id,ctx);assert.equal(conv.messages.length,2,point);assert.equal(conv.messages.at(-1)!.steps!.filter(x=>x.toolName==='run_sql').length,1,point);
      const events=await eventsOf(receipt.ref.id);
      assert.deepEqual(events.map(e=>Number(e.seq)),events.map((_,n)=>n+1),`${point}: sequence without gap`);
      assert.ok(events.some(e=>e.kind==='lease_expired'),point);assert.equal(events.at(-1)!.kind,'succeeded');
    }
  }finally{dynamic=undefined;crashAt=undefined;}
});
test('Cancel in the middle: the SQL run in flight is cancelled, the final status is cancelled and there are cancel_requested and cancelled events',async()=>{
  workerOn=false;dynamic=call('run_sql',{sql});
  try{
    const agent=await tess.defaultAgent(auth(),ctx);const c=await tess.createConversation(auth(),{agent:agent.agent},randomUUID(),ctx);
    const receipt=await tess.enqueue(auth(),'tess',{mode:'ask',conversation:c.ref,prompt:'Quantos pedidos?',sources:[],budget},randomUUID(),c.revision,ctx);
    let runId:string|undefined;
    for(let n=0;n<200&&!runId;n++){await sleep(25);runId=(await w.app.withTenant(A,s=>s.query<{run_id:string}>("SELECT run_id FROM fundacao.runs WHERE state IN ('queued','accepted') ORDER BY created_at DESC LIMIT 1"))).rows[0]?.run_id;}
    assert.ok(runId,'the run was admitted');
    const cancelled=await tess.cancelInvocation(auth(),receipt.ref.id,undefined,randomUUID(),ctx);
    assert.ok(['cancel_requested','cancelled'].includes(cancelled.state));
    assert.equal(await settled(receipt.ref.id),'cancelled');
    // Those who wait in line wake up in the next cycle (up to 1 s) and cancel the run in flight.
    let runState='';for(let n=0;n<80&&runState!=='canceled';n++){runState=(await w.app.withTenant(A,s=>s.query<{state:string}>('SELECT state FROM fundacao.runs WHERE run_id=$1',[runId]))).rows[0]!.state;if(runState!=='canceled')await sleep(50);}
    assert.equal(runState,'canceled');
    const kinds=(await eventsOf(receipt.ref.id)).map(e=>e.kind);
    assert.ok(kinds.includes('cancel_requested')&&kinds.at(-1)==='cancelled',kinds.join(','));
    const conv=await tess.getConversation(auth(),c.ref.id,ctx);assert.equal(conv.messages.at(-1)!.steps![0]!.state,'failed');
  }finally{dynamic=undefined;workerOn=true;await sleep(300);}
});

// DAT-176 T4 part 2 (a): Cold start. The pool is in `starting` and the run waits in line; the card shows "Waiting for compute...".
const poolState=async(state:string)=>{await w.app.withTenant(A,s=>s.query('UPDATE fundacao.compute_pools SET state=$1',[state]));};
const lastStep=async(conversationId:string)=>(await tess.getConversation(auth(),conversationId,ctx)).messages.at(-1)?.steps?.at(-1);
const resetKnobs=()=>{for(const k of Object.keys(knobs))delete (knobs as Record<string,unknown>)[k];};
async function coldStart(prompt='Quantos pedidos?',extraBudget:Record<string,unknown>={}){
  const agent=await tess.defaultAgent(auth(),ctx);const c=await tess.createConversation(auth(),{agent:agent.agent},randomUUID(),ctx);
  const receipt=await tess.enqueue(auth(),'tess',{mode:'ask',conversation:c.ref,prompt,sources:[],budget:{...budget,...extraBudget}},randomUUID(),c.revision,ctx);
  return {c,receipt};
}
test('Cold start: pool in starting, step shows "Waiting for compute...", longer wait than budget does not drop and execution deadline only counts after start',async()=>{
  workerOn=false;dynamic=p=>JSON.stringify(p).includes('Resultado de run_sql')?cite(p,'Existem 3 pedidos.'):{toolCalls:[{name:'run_sql',arguments:{sql}}]};
  Object.assign(knobs,{executionMs:60000,queueCapMs:30000,reserveMs:0});
  try{
    await poolState('starting');
    // Budget of 4 s and row of ~6 s: without extension the invocation would die by deadline.
    const {c,receipt}=await coldStart('Quantos pedidos?',{timeoutSeconds:4});
    let waiting;for(let n=0;n<200&&!waiting;n++){await sleep(50);const step=await lastStep(c.ref.id);if(step?.output==='Waiting for compute…')waiting=step;}
    assert.ok(waiting,'the waiting card was saved');assert.deepEqual([waiting.toolName,waiting.state],['run_sql','running']);
    assert.equal((await tess.getConversation(auth(),c.ref.id,ctx)).messages.at(-1)!.content,'Waiting for compute…');
    await sleep(6000);
    assert.equal((await w.app.withTenant(A,s=>s.query<{state:string}>('SELECT state FROM tess.agent_invocations WHERE invocation_id=$1',[receipt.ref.id]))).rows[0]!.state,'running','still waiting, without bursting the budget of 4 s');
    await poolState('ready');workerOn=true;
    assert.equal(await settled(receipt.ref.id),'succeeded');
    const step=(await lastStep(c.ref.id))!;assert.deepEqual([step.state,step.output],['done','1 row']);
    const events=await eventsOf(receipt.ref.id);
    assert.ok(events.some(e=>e.kind==='step_started'&&e.payload.status==='waiting'),'waiting event');
    assert.ok(events.some(e=>e.kind==='step_started'&&e.payload.status==='running'),'execution event');
  }finally{dynamic=undefined;workerOn=true;await poolState('ready');resetKnobs();await sleep(300);}
});
test('Cold departure: the execution period does not count the queue and starts counting when the run begins',async()=>{
  Object.assign(knobs,{executionMs:1500,queueCapMs:30000,reserveMs:0});dynamic=p=>JSON.stringify(p).includes('Resultado de run_sql')?cite(p,'Não terminou.'):{toolCalls:[{name:'run_sql',arguments:{sql}}]};
  try{
    // Row ~3 s with execution deadline of 1.5 s: the queue does not spend the deadline. When leaving the queue without completing, the execution count starts and bursts.
    workerOn=false;await poolState('starting');
    const first=await coldStart('Quantos pedidos?',{timeoutSeconds:100});
    await sleep(3000);
    assert.equal((await tess.getInvocation(auth(),first.receipt.ref.id,ctx)).state,'running');
    // The computer connects: a worker takes the run (out of line) and does not complete; the execution time count starts here.
    await poolState('ready');const claim=await w.runs.claim(A,worker);assert.ok(claim,'Run\'s out of line.');
    assert.equal(await settled(first.receipt.ref.id),'succeeded');
    const step=(await lastStep(first.c.ref.id))!;assert.equal(step.state,'failed');assert.match(step.output!,/não terminou no prazo/);
    assert.ok(!/compute não ficou pronto/.test(step.output!),'execution period, not queued');
  }finally{dynamic=undefined;workerOn=true;await poolState('ready');resetKnobs();await sleep(300);}
});
test('Cold start: the computer does not connect to the limit of the queue: legible failure step, cancelled run, no invented result',async()=>{
  workerOn=false;Object.assign(knobs,{executionMs:60000,queueCapMs:2500});
  const before=new Set((await w.app.withTenant(A,s=>s.query<{run_id:string}>('SELECT run_id FROM fundacao.runs'))).rows.map(r=>r.run_id));
  try{
    await poolState('starting');
    script=[call('run_sql',{sql}),p=>({answer:'O compute não ligou; não tenho o número.',citations:context(p).map(e=>e.source.citationId)})];
    const {c,receipt}=await coldStart();
    assert.equal(await settled(receipt.ref.id),'succeeded');
    const step=(await lastStep(c.ref.id))!;assert.equal(step.state,'failed');assert.match(step.output!,/O compute não ficou pronto a tempo/);assert.equal(step.table,undefined);
    const fresh=(await w.app.withTenant(A,s=>s.query<{run_id:string;state:string}>('SELECT run_id,state FROM fundacao.runs'))).rows.filter(r=>!before.has(r.run_id));
    assert.deepEqual(fresh.map(r=>r.state),['canceled']);
  }finally{workerOn=true;await poolState('ready');resetKnobs();await sleep(300);}
});
test('Cold departure: Stop during the wait cancels the invocation and run',async()=>{
  workerOn=false;Object.assign(knobs,{executionMs:60000,queueCapMs:30000});dynamic=call('run_sql',{sql});
  try{
    await poolState('starting');
    const {c,receipt}=await coldStart();
    for(let n=0;n<200&&(await lastStep(c.ref.id))?.output!=='Waiting for compute…';n++)await sleep(50);
    assert.equal((await lastStep(c.ref.id))?.output,'Waiting for compute…');
    const runId=(await w.app.withTenant(A,s=>s.query<{run_id:string}>("SELECT run_id FROM fundacao.runs WHERE state IN ('queued','accepted') ORDER BY created_at DESC LIMIT 1"))).rows[0]!.run_id;
    await tess.cancelInvocation(auth(),receipt.ref.id,undefined,randomUUID(),ctx);
    assert.equal(await settled(receipt.ref.id),'cancelled');
    // Those who wait wake up in the next cycle (up to 1 s) and cancel the run in flight.
    let runState='';for(let n=0;n<80&&runState!=='canceled';n++){runState=(await w.app.withTenant(A,s=>s.query<{state:string}>('SELECT state FROM fundacao.runs WHERE run_id=$1',[runId]))).rows[0]!.state;if(runState!=='canceled')await sleep(50);}
    assert.equal(runState,'canceled');
    assert.equal((await lastStep(c.ref.id))?.state,'failed');
  }finally{dynamic=undefined;workerOn=true;await poolState('ready');resetKnobs();await sleep(300);}
});

// Follow-up question after Stop or failed step: the history enters coherent and the answer does not fall into invalid_schema.
async function stopMidRun(){
  workerOn=false;dynamic=p=>JSON.stringify(p).includes('Resultado de find_tables')?{toolCalls:[{name:'run_sql',arguments:{sql}}]}:{toolCalls:[{name:'find_tables',arguments:{query:'pedidos'}}]};
  const agent=await tess.defaultAgent(auth(),ctx);const c=await tess.createConversation(auth(),{agent:agent.agent},randomUUID(),ctx);
  const receipt=await tess.enqueue(auth(),'tess',{mode:'ask',conversation:c.ref,prompt:'Quantos pedidos?',sources:[],budget},randomUUID(),c.revision,ctx);
  let runId:string|undefined;
  for(let n=0;n<200&&!runId;n++){await sleep(25);runId=(await w.app.withTenant(A,s=>s.query<{run_id:string}>("SELECT run_id FROM fundacao.runs WHERE state IN ('queued','accepted') ORDER BY created_at DESC LIMIT 1"))).rows[0]?.run_id;}
  await tess.cancelInvocation(auth(),receipt.ref.id,undefined,randomUUID(),ctx);
  assert.equal(await settled(receipt.ref.id),'cancelled');
  workerOn=true;dynamic=undefined;await sleep(300);
  return c;
}
const failingTurn=()=>{seen=[];script=[call('find_tables',{query:'pedidos'}),call('run_sql',{sql:'DROP TABLE workspace.default.pedidos'}),()=>({answer:'Não consegui rodar o SQL agora.',citations:[]}),()=>({answer:'Não consegui rodar o SQL agora.',citations:[]})];};
const followUp=async(c:Conversation)=>{
  failingTurn();
  const fresh=await tess.getConversation(auth(),c.ref.id,ctx);
  return tess.invoke(auth(),'tess',{mode:'ask',conversation:fresh.ref,prompt:'E por região?',sources:[],budget},randomUUID(),fresh.revision,ctx);
};
test('after Stop, the next question works; the canceled speech is interrupted, without citation or orphan source',async()=>{
  try{
    const c=await stopMidRun();
    const stopped=await tess.getConversation(auth(),c.ref.id,ctx);
    assert.deepEqual([stopped.messages[1]!.citationIds,stopped.messages[1]!.sources],[[],[]]);
    assert.ok(stopped.messages[1]!.steps!.some(s=>s.state==='failed'));
    const inv=await followUp(c);
    assert.equal(inv.state,'succeeded');
    assert.ok(JSON.stringify(seen[0]!.messages).includes('Stopped before the step ran'));
    const conv=await tess.getConversation(auth(),c.ref.id,ctx);
    assert.equal(conv.messages.length,4);assert.match(conv.messages[3]!.content,/Não consegui/);
  }finally{dynamic=undefined;workerOn=true;await sleep(300);}
});
test('after a failed step (run_sql error), the follow-up question works',async()=>{
  failingTurn();
  const first=await ask();
  assert.equal(first.invocation.state,'succeeded');
  assert.deepEqual(first.steps.map(s=>[s.toolName,s.state]),[['find_tables','done'],['run_sql','failed']]);
  const inv=await followUp(first.conv);
  assert.equal(inv.state,'succeeded');
});
test('citation remains mandatory when SQL read the table successfully',async()=>{
  script=[call('find_tables',{query:'pedidos'}),call('run_sql',{sql}),()=>({answer:'São 3 pedidos.',citations:[]}),()=>({answer:'São 3 pedidos.',citations:[]})];
  await assert.rejects(ask(),(e:{code?:string;details?:Array<{field:string}>})=>e.code==='invalid_schema'&&e.details?.[0]?.field==='citations');
});
test('semantic search without indexer: quick failure with clear motive and Tess goes on without it (proportion panel does not lock)',async()=>{
  // Without semantic search worker the search is in line forever; before the invocation waited the entire term (~100 s).
  script=[call('semantic_search',{query:'atrasos por região'}),call('semantic_search',{query:'de novo'}),()=>({answer:'Sigo sem a busca semântica.',citations:[]})];seen=[];
  const began=Date.now();
  const {invocation,steps}=await ask(ana(),'Proponha um painel de atrasos.');
  assert.equal(invocation.state,'succeeded');
  assert.ok(Date.now()-began<8000,`demorou ${Date.now()-began} ms`);
  assert.deepEqual(steps.map(s=>[s.toolName,s.state]),[['semantic_search','failed'],['semantic_search','failed']]);
  assert.match(steps[0]!.output!,/Busca semântica indisponível/);
  assert.match(JSON.stringify(seen.at(-1)!.messages),/Busca semântica indisponível/);
  // The order won't be in line forever.
  const stuck=(await w.app.withTenant(A,s=>s.query("SELECT count(*)::int AS n FROM tess.semantic_searches WHERE state='queued'"))).rows[0]!.n;assert.equal(stuck,0);
});
test('conceptual question after a speech with run_sql: leaves without forced citation and without invalid_schema; given read in this speech without citation continues refused',async()=>{
  script=[call('find_tables',{query:'pedidos'}),call('run_sql',{sql}),p=>cite(p,'Existem 3 pedidos em workspace.default.pedidos.')];
  const first=await ask();
  assert.equal(first.invocation.state,'succeeded');assert.ok(first.invocation.citations.length>0);
  const follow=async(prompt:string)=>{const fresh=await tess.getConversation(auth(),first.conv.ref.id,ctx);return tess.invoke(auth(),'tess',{mode:'ask',conversation:fresh.ref,prompt,sources:[],budget},randomUUID(),fresh.revision,ctx);};
  // Conceptual, without tool, empty quotations: the source of the previous speech is in the context but does not require.
  script=[()=>({answer:'Um notebook é um documento com código, resultados e texto.',citations:[]})];seen=[];
  const conceptual=await follow('O que são os notebooks?');
  assert.equal(conceptual.state,'succeeded');assert.deepEqual(conceptual.citations,[]);
  assert.equal(seen.length,1);
  // The same source remains citable if the model wants to.
  script=[p=>cite(p,'Sobre os pedidos de antes: eram 3.')];
  assert.equal((await follow('Lembra quantos pedidos eram?')).state,'succeeded');
  // Wrap ```json with code blocks within the answer (real Sonnet case): accepted.
  const fenced='```json\n'+JSON.stringify({answer:'Exemplo:\n```sql\nSELECT 1\n```\nFim.',citations:[]})+'\n```';
  script=[()=>fenced as unknown as object];
  assert.equal((await follow('Um exemplo mais completo?')).state,'succeeded');
  // Data read NESTA speaks and answer without citation: refused (the rule of reasoning has not changed).
  script=[call('find_tables',{query:'pedidos'}),call('run_sql',{sql}),()=>({answer:'São 3 pedidos.',citations:[]}),()=>({answer:'São 3 pedidos.',citations:[]})];
  await assert.rejects(follow('E agora, quantos pedidos?'),(e:{code?:string;details?:Array<{field:string}>})=>e.code==='invalid_schema'&&e.details?.[0]?.field==='citations');
});
test('find_tables with empty name lists only the tables that the person can see, with limit and warning',async()=>{
  script=[call('find_tables',{query:''}),p=>cite(p,'Você vê workspace.default.pedidos.')];seen=[];
  const ana1=await ask(ana(),'Quais tabelas você tem disponível?');
  assert.equal(ana1.invocation.state,'succeeded');
  assert.deepEqual(ana1.steps[0]!.found,['workspace.default.pedidos']);
  assert.ok(JSON.stringify(seen[1]!.messages).replace(/\\"/g,'"').includes('"listing":["workspace.default.pedidos"]'));
  // Person without dataset reading sees nothing.
  script=[call('find_tables',{query:''}),()=>({answer:'Não vejo tabelas.',citations:[]})];seen=[];
  const carol1=await ask(carol(),'Quais tabelas você tem disponível?');
  assert.equal(carol1.invocation.state,'succeeded');assert.deepEqual(carol1.steps[0]!.found,[]);
  assert.ok(!JSON.stringify(seen[1]!.messages).includes(datasetId)&&!JSON.stringify(seen[1]!.messages).includes('workspace.default.pedidos\"'));
  // Limit: 55 visible tables → list 50, warns that there is more and total 56.
  const bulk:string[]=[];for(let n=0;n<55;n++)bulk.push((await w.dataset(A,`volume-${n}`,ordersSchema)).id);
  await w.allow(A,[{id:datasetId,columns:['id','region','amount']},...bulk.map(id=>({id,columns:['id']}))]);
  await w.app.withTenant(A,async s=>{for(const [n,id] of bulk.entries())await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:`volume_${String(n).padStart(2,'0')}`,datasetId:id,createdBy:'admin',now:w.clock.current});});
  try{
    script=[call('find_tables',{query:''}),p=>cite(p,'Há muitas tabelas.')];seen=[];
    const many=await ask(ana(),'Liste as tabelas');
    assert.equal(many.invocation.state,'succeeded');
    const payload=JSON.stringify(seen[1]!.messages).replace(/\\"/g,'"');
    assert.ok(payload.includes('"truncated":true')&&payload.includes('"totalVisible":56'));
    const listing=/"listing":(\[[^\]]*\])/.exec(payload.replace(/\\"/g,'"'));
    assert.equal(JSON.parse(listing![1]!).length,50);
  }finally{await w.app.withTenant(A,s=>s.query("DELETE FROM dados.table_names WHERE table_name LIKE 'volume_%'").catch(()=>undefined));}
});
test('DAT-291: Deleted table does not hold the conversation: it opens without the answer, does not continue and can be deleted',async()=>{
  const id=(await w.dataset(A,'Fornecedores',ordersSchema)).id;
  await w.allow(A,[{id:datasetId,columns:['id','region','amount']},{id,columns:['id','region','amount']}]);
  await w.app.withTenant(A,s=>w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'fornecedores',datasetId:id,createdBy:'admin',now:w.clock.current}));
  script=[call('run_sql',{sql:'SELECT COUNT(*) AS total_pedidos FROM workspace.default.fornecedores'}),p=>cite(p,'Existem 3 fornecedores.')];
  const {conv}=await ask(ana(),'Quantos fornecedores existem?');
  assert.equal(conv.messages.at(-1)!.content,'Existem 3 fornecedores.');
  const admin=identityOf(A,'admin',{groups:['admins']});
  unwrap(await w.app.withTenant(A,s=>w.catalog.dropTable(s,admin,{catalog:'workspace',schema:'default',table:'fornecedores'},1,randomUUID(),ctx)));
  const open=await tess.getConversation(auth(),conv.ref.id,ctx),answer=open.messages.at(-1)!;
  assert.equal(open.messages[0]!.content,'Quantos fornecedores existem?');
  assert.equal(answer.unavailable,true);assert.equal(answer.content,UNAVAILABLE_ANSWER);assert.deepEqual(answer.sources,[]);
  assert(!JSON.stringify(open.messages).includes('Existem 3'));
  // The model never gets what's out of the conversation.
  seen=[];await assert.rejects(tess.invoke(auth(),'tess',{mode:'ask',conversation:open.ref,prompt:'E agora?',sources:[],budget},randomUUID(),open.revision,ctx));
  assert.equal(seen.length,0);
  const now=await tess.getConversation(auth(),conv.ref.id,ctx);
  assert.equal((await tess.forgetConversation(auth(),conv.ref.id,{resources:[now.ref],reason:'user_request'},now.revision,randomUUID(),ctx)).state,'deleted');
});
