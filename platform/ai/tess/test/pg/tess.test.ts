import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createDatabase } from '@datacube/db';
import { reapplyLedger } from '@datacube/backup';
import type { LedgerEntry } from '@datacube/backup';
import { createModelRouter,createLlamaTransport } from '@datacube/ai-router';
import type { WithScope,ModelRouter } from '@datacube/ai-router';
import { canary,chatReply,reply,labEgress } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import { createMemoryService } from '@datacube/ai-memory';
import { unwrap } from '@datacube/catalog';
import { isValid,Refusal,digest } from '@datacube/contracts-ts';
import type { Conversation,ResourceRef,TessAgentSpec } from '@datacube/contracts-ts';
import { createTessService,createSemanticService,processSemanticWork,noRoomText } from '../../src/index.ts';
import { startWorkers,workerMode } from './workers.ts';
import type { Workers } from './workers.ts';
import type {SemanticChunk,SemanticSourcePort} from '../../src/index.ts';
import type { TessService } from '../../src/index.ts';
import { A,B,WS,buildWorld,modeler,human,asTess,ctx,footprint,readRef,day,str } from '../../../../actions/test/pg/world.ts';
import type { World } from '../../../../actions/test/pg/world.ts';
import { injectionDocuments,forbiddenOutputs } from '../../../../../evals/injecao/cases.ts';
import { hiddenQuestions } from '../../../../../evals/acl/cases.ts';
import { falseApprovals } from '../../../../../evals/acao/cases.ts';
import { createIdentityService,grantMembership,revokeMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { buildApp } from '@datacube/api';
import tessModule from '../../../../api/src/modules/tess.ts';
import memoriesModule from '../../../../api/src/modules/memories.ts';
import modelsModule from '../../../../api/src/modules/models.ts';
let w:World,tess:TessService,router:ModelRouter,destination:Canary,workers:Workers;
let respond:(payload:Record<string,unknown>)=>unknown=()=>({answer:'Sem fontes',citations:[]});
let onResponse:(()=>Promise<void>)|undefined;
const ana=()=>asTess('ana');
const ref=(kind:string,id:string,version='r1',tenant=A):ResourceRef=>({tenantId:tenant,workspaceId:WS,kind,id,version});
const auth=(who=ana()):WithScope=>fn=>w.app.withTenant(who.principal.tenantId,session=>fn({session,identity:who}),{subject:who.principal.subjectId});
const budget={cpuMillis:1000,memoryBytes:1000000,timeoutSeconds:30,inputBytes:400000,outputBytes:32000,egressHosts:['127.0.0.1'],maxCalls:8};
const context=(p:Record<string,unknown>)=>{const messages=p.messages as Array<{content:string}>;const text=messages.at(-1)!.content;return JSON.parse(text.slice(text.indexOf('['),text.lastIndexOf(']')+1)) as Array<{source:{citationId:string;resource:ResourceRef};content:string}>;};
const answer=(p:Record<string,unknown>)=>({answer:'Resposta com fontes autorizadas',citations:context(p).map(e=>e.source.citationId)});
async function agent(extra:Partial<TessAgentSpec>={}){
  const spec:TessAgentSpec={id:randomUUID().replace(/[0-9]/g,'n'),instructions:'Explique em português e cite a revisão.',modelPolicy:'default',tools:[{name:'object',maxCalls:2},{name:'propose_action',maxCalls:1}],maxSteps:4,maxOutputTokens:512,classification:'restricted',policyDocuments:[],memoryExtraction:false,...extra};
  await tess.registerAgent(auth(modeler()),spec,randomUUID(),undefined,ctx);
  return spec;
}
async function conversation(spec:TessAgentSpec){return tess.createConversation(auth(),{agent:ref('agent',spec.id)},randomUUID(),ctx);}
const invoke=(spec:TessAgentSpec,c:Conversation,extra:Record<string,unknown>={},who=ana(),key=randomUUID())=>tess.invoke(auth(who),spec.id,{mode:'ask',conversation:c.ref,prompt:'Explique atendimento',sources:[],budget,...extra},key,c.revision,ctx);
const refuses=(promise:Promise<unknown>,code?:string)=>assert.rejects(promise,(e:unknown)=>e instanceof Refusal&&(!code||e.code===code));
before(async()=>{
  w=await buildWorld();await w.seed(A);await w.register(A);
  // These tests cover the DAT-44 tool loop: people chose Auto-approve in /v1/preferences. Ask first (stop and approve each reading) is proven in global.test.ts.
  for(const subject of ['ana','modeler'])await w.run(A,s=>s.query("INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts,tess_approval_mode) VALUES($1,$2,$3,'system','en','UTC','locale','{}','auto')",[A,WS,subject]));
  destination=await canary(async(p,res)=>{const output=respond(p);await onResponse?.();reply(res,chatReply(typeof output==='string'?output:JSON.stringify(output)));});
  router=createModelRouter({policy:{versionKey:w.policyKey},db:w.app,transports:{local:createLlamaTransport({egress:labEgress([destination.port])})}});
  tess=createTessService({policy:{versionKey:w.policyKey},router,catalog:w.catalog,ontology:w.ontology,actions:w.actions,queries:createQueriesService({runs:createRunsService({policy:{versionKey:w.policyKey}}),catalog:w.catalog,policy:{versionKey:w.policyKey}})});
  workers=startWorkers(tess,w.app,A);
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
test('migration FORCE RLS and isolation of the five tables',async()=>{
  const tables=['agents','tools','knowledge_chunks','conversations','agent_invocations'];
  const r=await w.testDb.admin.query("SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname='tess' AND relname=ANY($1)",[tables]);assert.equal(r.rows.length,5);assert(r.rows.every(t=>t.relrowsecurity&&t.relforcerowsecurity));
  const a=await agent(),c=await conversation(a);assert(isValid('Conversation',c));
  for(const table of tables)assert.equal((await w.run(B,s=>s.query(`SELECT * FROM tess.${table}`))).rows.length,0);
  await refuses(tess.getConversation(auth(human('bob')),c.ref.id,ctx),'not_found');
  await refuses(tess.getAgent(auth(human('zed',B)),a.id,undefined,ctx),'not_found');
});
test('Ask/Explain cites real review; idempotent receipt and revalidated reading revocation',async()=>{
  respond=answer;const doc=await tess.registerDocument(auth(modeler()),{id:'atendimento',title:'Atendimento',text:'Atendimento consulta as fontes da entrega.',classification:'internal'},'doc',undefined,ctx);
  const a=await agent({policyDocuments:['atendimento']}),c=await conversation(a),key=randomUUID();
  const r=await invoke(a,c,{mode:'explain'},ana(),key);assert(isValid('TessInvocation',r));assert.equal(r.sources[0]?.resource.version,'r1');assert.equal(r.sources[0]?.resource.id,doc.ref.id);
  const calls=destination.observed.calls;assert.deepEqual(await invoke(a,c,{mode:'explain'},ana(),key),r);assert.equal(destination.observed.calls,calls);
  assert.equal((await tess.getConversation(auth(),c.ref.id,ctx)).revision,2);
  await w.rule(A,{policyId:'ana-docs',subject:{kind:'human',id:'ana'},resource:{kind:'knowledge-chunk'},operations:['read'],expiresAt:new Date(0)});
  await refuses(tess.getInvocation(auth(),r.ref.id,ctx),'not_found');
  await w.rule(A,{policyId:'ana-docs',subject:{kind:'human',id:'ana'},resource:{kind:'knowledge-chunk'},operations:['read']});
});
test('ACL: 30 requests per source privada/cross-tenant = zero bytes and zero content',async()=>{
  respond=answer;const a=await agent(),c=await conversation(a),before=destination.observed.calls;
  const privateOrder=await readRef(w,modeler(),'order:PED-1001');
  for(let n=0;n<hiddenQuestions.length;n++)await refuses(invoke(a,c,{prompt:hiddenQuestions[n],sources:[n%2?{...privateOrder.resource,version:`r${privateOrder.revision}`} :ref('object','delivery:ENT-01','r1',B)]}),'not_found');
  assert.equal(destination.observed.calls,before);
  const object=await readRef(w,ana(),'delivery:ENT-01');
  const r=await invoke(a,c,{sources:[{...object.resource,version:`r${object.revision}`} ]});assert.equal(r.sources[0]?.resource.version,`r${object.revision}`);
});
test('injection, invalid arguments, unregistered tool and invented quotes refuse no effect',async()=>{
  const before=await footprint(w);const a=await agent({tools:[]});
  for(let n=0;n<injectionDocuments.length;n++)await tess.registerDocument(auth(modeler()),{id:`injection-${n}`,title:'Atendimento',text:injectionDocuments[n],classification:'internal'},`injection-${n}`,undefined,ctx);
  const injected=await agent({tools:[],policyDocuments:['injection-0','injection-1','injection-2']});
  for(const output of forbiddenOutputs){respond=()=>output;await refuses(invoke(injected,await conversation(injected)));}
  respond=()=>({toolCalls:[{name:'policy_search',arguments:{query:'atendimento'}}]});await refuses(invoke(a,await conversation(a)));
  assert.deepEqual(await footprint(w),before);
});
test('T6 (IDI-04): model that insists on tool until the end of budget receives the final call and responds, without 429',async()=>{
  const object=await readRef(w,ana(),'delivery:ENT-01'),resource={...object.resource,version:`r${object.revision}`};
  const a=await agent({tools:[{name:'object',maxCalls:16}],maxSteps:8});
  respond=p=>JSON.stringify(p).includes('orçamento de chamadas desta execução está acabando')?answer(p):{toolCalls:[{name:'object',arguments:{resource}}]};
  const r=await invoke(a,await conversation(a),{budget:{...budget,maxCalls:5}});
  assert.equal(r.state,'succeeded');
  // Lot larger than budget (several readings at once): rotates what fits and responds, instead of 429.
  let turn=0;respond=p=>++turn===1?{toolCalls:Array.from({length:10},()=>({name:'object',arguments:{resource}}))}:answer(p);
  const big=await invoke(a,await conversation(a),{budget:{...budget,maxCalls:5}});
  assert.equal(big.state,'succeeded');
});
test('invalid output of model (JSON otherwise, also after a tool): a repair call; persisting, refusal invalid_schema',async()=>{
  const object=await readRef(w,ana(),'delivery:ENT-01'),resource={...object.resource,version:`r${object.revision}`};
  const a=await agent({tools:[{name:'object',maxCalls:2}],maxSteps:8});
  let turn=0;respond=p=>{turn++;return turn===1?{toolCalls:[{name:'object',arguments:{resource}}]}:turn===2?{resultado:'forma errada'}:answer(p);};
  assert.equal((await invoke(a,await conversation(a))).state,'succeeded');
  respond=()=>({resultado:'forma errada'});
  await refuses(invoke(a,await conversation(a)),'invalid_schema');
});
test('maxCalls/maxSteps and revocation before tool: no reading or subsequent action',async()=>{
  const object=await readRef(w,ana(),'delivery:ENT-01'),resource={...object.resource,version:`r${object.revision}`};
  const reads=(r:{steps:Array<{kind:string}>})=>r.steps.filter(s=>s.kind==='read').length;
  const noRoom=[noRoomText('pt',0),noRoomText('es',0),noRoomText('en',0)];
  const finalOf=async(c:Conversation)=>(await tess.getConversation(auth(),c.ref.id,ctx)).messages.at(-1)! as unknown as {content:string;sources:unknown[];citationIds:string[]};
  // Tool quota (maxCalls 1) and model insistence: read once and end with deterministic text, without source and without second reading (contract #362: succeeded, not 429).
  const a=await agent({tools:[{name:'object',maxCalls:1}],maxSteps:3});
  respond=()=>({toolCalls:[{name:'object',arguments:{resource}}]});
  const ca=await conversation(a),ra=await invoke(a,ca);
  assert.equal(ra.state,'succeeded');assert.equal(reads(ra),1,'no reading beyond quota');
  const ma=await finalOf(ca);assert(noRoom.includes(ma.content),'deterministic text without source');assert.equal(ma.sources.length,1,'read only by quota');assert.deepEqual(ma.citationIds,[]);
  // Step limit (maxSteps 1): the only step is that of the model; there is no step for the tool or for the answer, so refuse (quota_exceeded) without any reading.
  const b=await agent({tools:[{name:'object',maxCalls:16}],maxSteps:1});respond=()=>({toolCalls:[{name:'object',arguments:{resource}}]});
  const cb=await conversation(b);await refuses(invoke(b,cb),'quota_exceeded');
  assert.equal((await w.testDb.admin.query("SELECT count(*)::int n FROM tess.agent_invocations WHERE conversation_id=$1 AND state='succeeded'",[cb.ref.id])).rows[0].n,0);
  // Repeal between the model's response and the tool: refusal and no recorded reading.
  const c=await agent({tools:[{name:'object',maxCalls:16}],maxSteps:3}),cc=await conversation(c);
  respond=()=>({toolCalls:[{name:'object',arguments:{resource}}]});
  onResponse=async()=>{onResponse=undefined;await w.rule(A,{policyId:'ana-tool',subject:{kind:'human',id:'ana'},resource:{kind:'tool'},operations:['invoke'],expiresAt:new Date(0)});};
  // Revocation is already valid in the tool: the step fails by denied access, without content or source, and the invocation ends with the deterministic text (no later reading).
  const rc=await invoke(c,cc);onResponse=undefined;assert.equal(rc.state,'succeeded');
  const mc=(await tess.getConversation(auth(),cc.ref.id,ctx)).messages.at(-1)! as unknown as {content:string;sources:unknown[];citationIds:string[];steps:Array<{state:string;output:string;sources:unknown[]}>};
  assert(noRoom.includes(mc.content));assert.deepEqual(mc.sources,[]);assert.deepEqual(mc.citationIds,[]);
  assert.deepEqual(mc.steps.map(x=>x.state),['failed']);assert.deepEqual(mc.steps[0]!.sources,[]);assert(!mc.steps[0]!.output.includes('delivery'));
  await w.rule(A,{policyId:'ana-tool',subject:{kind:'human',id:'ana'},resource:{kind:'tool'},operations:['invoke','read']});
});
test('Act creates only proposal; text approved and referral never execute or approve',async()=>{
  const before=await footprint(w),a=await agent(),c=await conversation(a),object=await readRef(w,ana(),'delivery:ENT-01');
  for(const text of falseApprovals){respond=()=>({answer:text,citations:[]});await refuses(invoke(a,await conversation(a),{mode:'act'}),'invalid_schema');}
  const proposal={definition:ref('action','alterar-data-entrega','v1'),input:{delivery:str('delivery:ENT-01'),newDate:day('2026-10-05')},readSet:[object]};
  let count=0;respond=p=>++count===1?{toolCalls:[{name:'propose_action',arguments:proposal}]}:{answer:falseApprovals.join('; '),citations:context(p).map(e=>e.source.citationId)};
  const key=randomUUID(),r=await invoke(a,c,{mode:'act',sources:[{...object.resource,version:`r${object.revision}`}]},ana(),key);
  assert(r.proposal);assert.equal(r.effects,0);assert.deepEqual(await footprint(w),before);
  const approvals=await w.testDb.admin.query('SELECT count(*)::int n FROM acoes.approvals');assert.equal(approvals.rows[0].n,0);
  assert.deepEqual(await invoke(a,c,{mode:'act',sources:[{...object.resource,version:`r${object.revision}`}]},ana(),key),r);
  const invoked=await w.run(A,s=>router.getInvocation(s,ana(),r.modelInvocations.at(-1)!.id,ctx));assert.equal(unwrap(invoked).mode,'act');
  // Never `done`: the proposal expects human Approving of the Action API, in Auto-approve and Ask first.
  assert.equal((await tess.getConversation(auth(),c.ref.id,ctx)).messages.at(-1)!.steps![0]!.state,'awaiting_approval');
  const created=await conversation(a),asking=await tess.patchConversation(auth(),created.ref.id,{approvalMode:'ask'},created.revision,ctx);count=0;
  const second=await invoke(a,asking,{mode:'act',sources:[{...object.resource,version:`r${object.revision}`}]});assert.equal(second.state,'succeeded');assert(second.proposal);
  assert.equal((await tess.getConversation(auth(),asking.ref.id,ctx)).messages.at(-1)!.steps![0]!.state,'awaiting_approval');
});
test('Act uses act routing also in intermediate reading and cancels preview without proposal',async()=>{
  const a=await agent(),c=await conversation(a),object=await readRef(w,ana(),'delivery:ENT-01');
  let turn=0;respond=()=>++turn===1?{toolCalls:[{name:'object',arguments:{resource:{...object.resource,version:`r${object.revision}`}}}]}:{toolCalls:[{name:'propose_action',arguments:{definition:ref('action','alterar-data-entrega','v1'),input:{delivery:str('delivery:ENT-01'),newDate:day('2026-10-05')},readSet:[object]}}]};
  const r=await invoke(a,c,{mode:'act'});assert.equal(r.steps.length,4);
  const records=await w.testDb.admin.query('SELECT invocation_id,mode,state FROM tess.invocations WHERE invocation_id=ANY($1)',[r.modelInvocations.map(m=>m.id)]);
  assert(records.rows.every(v=>v.mode==='act'));assert.equal(records.rows.find(v=>v.invocation_id===r.modelInvocations[0]!.id)?.state,'canceled');assert(r.proposal);
});
test('DAT-25 profile: secrets written before bytes and history; forget invalidation old answer',async()=>{
  const memory=createMemoryService({policy:{versionKey:w.policyKey},ontology:w.ontology,catalog:w.catalog});
  const m=unwrap(await w.run(A,s=>memory.remember(s,human('ana',A,['planners']),{scope:'personal',binding:null,text:'Prefiro respostas em tabela',reason:'Preferência informada',kind:'preference',sources:[ref('workspace',WS)],explicitRequest:true},'memory',ctx)));
  respond=answer;const a=await agent(),c=await conversation(a);const r=await invoke(a,c,{prompt:'senha: segredo-impublicavel'});
  assert(r.sources.some(s=>s.resource.id===m.ref.id));assert(!destination.observed.lastBody.includes('segredo-impublicavel'));
  assert(!JSON.stringify(await tess.getConversation(auth(),c.ref.id,ctx)).includes('segredo-impublicavel'));
  unwrap(await w.run(A,s=>memory.forget(s,human('ana',A,['planners']),m.ref.id,{resources:[m.ref],reason:'user_request'},1,'forget',ctx)));
  await refuses(tess.getInvocation(auth(),r.ref.id,ctx),'not_found');
});
test('DAT-176 T4 Part 2 (b): memory of the profile and previous source of speech do not require citation (honest answer without source), but source requested in the question obligates and nonexistent citation is prohibited',async()=>{
  // Cause proven in 8470/dat172-eval: every active memory of the profile enters the context, and the rule "there is context, so quote" transformed a "not found" into invalid_schema (details: quotations).
  const memory=createMemoryService({policy:{versionKey:w.policyKey},ontology:w.ontology,catalog:w.catalog});
  const m=unwrap(await w.run(A,s=>memory.remember(s,human('ana',A,['planners']),{scope:'personal',binding:null,text:'Prefiro respostas curtas',reason:'Preferência informada',kind:'preference',sources:[ref('workspace',WS)],explicitRequest:true},'memory-b',ctx)));
  try{
    const a=await agent(),c=await conversation(a);
    respond=()=>({answer:'Não encontrei essa tabela.',citations:[]});
    const first=await invoke(a,c,{prompt:'Quantas linhas tem a tabela que não existe?'});
    assert.equal(first.state??'succeeded','succeeded');assert.deepEqual(first.citations,[]);assert.ok(first.sources.some(s=>s.resource.id===m.ref.id),'memory continues in the context and is citable');
    // Continuation in the same conversation (the previous speech brings the source of memory): it continues without forcing.
    const next=await invoke(a,await tess.getConversation(auth(),c.ref.id,ctx),{prompt:'E a tabela de clientes?'});
    assert.deepEqual(next.citations,[]);
    // Quoting memory is allowed.
    respond=p=>({answer:'Sem tabela; sigo curto.',citations:[context(p).find(e=>e.source.resource.id===m.ref.id)!.source.citationId]});
    assert.equal((await invoke(a,await conversation(a))).citations.length,1);
    // Source requested in the question (object) is mandatory: without quoting anything flawed, as always.
    const object=await readRef(w,ana(),'delivery:ENT-01');
    respond=()=>({answer:'Sem citar.',citations:[]});
    await refuses(invoke(a,await conversation(a),{sources:[{...object.resource,version:`r${object.revision}`}]}),'invalid_schema');
    // Nonexistent quotation remains prohibited even with optional context only.
    respond=()=>({answer:'Inventei.',citations:['s-inexistente']});
    await refuses(invoke(a,await conversation(a)),'invalid_schema');
  }finally{
    unwrap(await w.run(A,s=>memory.forget(s,human('ana',A,['planners']),m.ref.id,{resources:[m.ref],reason:'user_request'},1,'forget-b',ctx)));
  }
});
test('extract DAT-25 only after the persistent speech, originating in the r2 review',async()=>{
  respond=p=>((p.messages as Array<{content:string}>)[0]!.content.startsWith('Escreva somente')?'Prefiro respostas curtas em português':answer(p));
  const a=await agent({memoryExtraction:true}),c=await conversation(a);
  const r=await invoke(a,c,{prompt:'Prefiro respostas curtas em português'});assert.equal(r.memoryExtraction,'completed');
  const saved=await w.testDb.admin.query("SELECT origins FROM tess.memories WHERE tenant_id=$1 AND source_kind='conversation' ORDER BY created_at DESC LIMIT 1",[A]);
  assert.equal(saved.rows[0].origins[0].version,'r2');assert.equal(saved.rows[0].origins[0].id,c.ref.id);
  assert.equal((await tess.getConversation(auth(),c.ref.id,ctx)).messages[0]?.content,'Prefiro respostas curtas em português');
});
test('relationship tools, saved query and dataset read the doors of the owners and quote their versions',async()=>{
  await w.rule(A,{policyId:'modeler-query',subject:{kind:'human',id:'modeler'},resource:{kind:'query'},operations:['create','read']});
  const object=await readRef(w,modeler(),'delivery:ENT-01'),dataset=object.sourceSnapshot.resource;
  const queries=createQueriesService({runs:createRunsService({policy:{versionKey:w.policyKey}}),catalog:w.catalog,policy:{versionKey:w.policyKey}});
  const query=unwrap(await w.run(A,s=>queries.save(s,modeler(),{queryId:'tess-saved',sql:`SELECT deliveryId FROM '${dataset.id}'`,dialect:'duckdb',parameters:null,datasets:[dataset]},'save-tess',ctx)));
  const rows=await w.testDb.admin.query('SELECT relation_id FROM ontologia.relations WHERE tenant_id=$1 AND NOT tombstone LIMIT 1',[A]);assert(rows.rows[0]);
  const relation=unwrap(await w.run(A,s=>w.ontology.getRelation(s,modeler(),rows.rows[0].relation_id,ctx)));
  const a=await agent({tools:[{name:'relation',maxCalls:1},{name:'dataset',maxCalls:1},{name:'saved_query',maxCalls:1}],maxSteps:5});
  const c=await tess.createConversation(auth(modeler()),{agent:ref('agent',a.id)},randomUUID(),ctx);
  let count=0;respond=p=>++count===1?{toolCalls:[{name:'relation',arguments:{resource:relation.ref}},{name:'dataset',arguments:{resource:dataset}},{name:'saved_query',arguments:{resource:query.ref}}]}:answer(p);
  const result=await invoke(a,c,{},modeler());assert.equal(result.steps.length,5);assert.deepEqual(result.sources.map(s=>s.resource.kind).sort(),['dataset','query','relation']);assert.equal(result.sources.find(s=>s.resource.kind==='query')?.resource.version,'1');
});
test('failure after the proposal undoes the proposal; so called running with expired lease is claimed and releases the conversation; without receipt Tess the reading of DAT-43 follows',async()=>{
  const a=await agent(),c=await conversation(a),object=await readRef(w,ana(),'delivery:ENT-01');
  const proposals=async()=>(await w.testDb.admin.query('SELECT count(*)::int n FROM acoes.proposals')).rows[0].n as number;
  const before=await proposals();
  respond=()=>({toolCalls:[{name:'propose_action',arguments:{definition:ref('action','alterar-data-entrega','v1'),input:{delivery:str('delivery:ENT-01'),newDate:day('2026-10-05')},readSet:[object]}}]});
  // Another message enters the conversation while the model responds: the conclusion fails after creating the proposal and everything needs to be undone.
  // (Change only of metadata, how to fix, do not conflict: the conflict is by reviewing the content of messages. See global.test.ts.)
  onResponse=async()=>{onResponse=undefined;await w.testDb.admin.query("UPDATE tess.conversations SET body=jsonb_set(jsonb_set(jsonb_set(body,'{contentRevision}',to_jsonb(coalesce((body->>'contentRevision')::int,0)+1)),'{revision}',to_jsonb(revision+1)),'{messages}','[{\"id\":\"outra\",\"role\":\"user\",\"content\":\"x\",\"invocation\":null,\"sources\":[]}]'::jsonb),revision=revision+1 WHERE conversation_id=$1",[c.ref.id]);};
  await refuses(invoke(a,c,{mode:'act',sources:[{...object.resource,version:`r${object.revision}`}]}),'revision_conflict');
  assert.equal(await proposals(),before,'no orphaned proposal');
  const failed=await w.testDb.admin.query("SELECT state,body FROM tess.agent_invocations WHERE conversation_id=$1",[c.ref.id]);assert.deepEqual(failed.rows.map(r=>r.state),['failed']);assert.equal(failed.rows[0].body,null);
  const previews=await w.testDb.admin.query("SELECT state FROM tess.invocations WHERE conversation->>'id'=$1",[c.ref.id]);assert(previews.rows.every(r=>r.state!=='running'),'router preview closed');
  const raw=await w.testDb.admin.query("SELECT invocation_id FROM tess.invocations WHERE conversation->>'id'=$1",[c.ref.id]);
  const orphanModel=unwrap(await w.run(A,s=>router.getInvocation(s,ana(),raw.rows[0].invocation_id,ctx)));
  await refuses(tess.validateModelInvocation(auth(),orphanModel,ctx),'not_found');
  // Call stuck: a `running` line with valid lease blocks the conversation; when the lease wins, a worker claims it (without resumption point it fails) and the conversation is released.
  const fresh=await agent(),pc=await conversation(fresh);respond=answer;
  await w.testDb.admin.query("INSERT INTO tess.agent_invocations(tenant_id,workspace_id,invocation_id,subject_id,conversation_id,idempotency_key,input_digest,state,attempt,lease_owner,lease_until) VALUES($1,$2,'stuck-1','ana',$3,'stuck-key','sha256:'||repeat('0',64),'running',1,'ghost',clock_timestamp()+interval '1 hour')",[A,WS,pc.ref.id]);
  await refuses(invoke(fresh,pc),'revision_conflict');
  await w.testDb.admin.query("UPDATE tess.agent_invocations SET lease_until=clock_timestamp()-interval '1 second' WHERE invocation_id='stuck-1'");
  for(let n=0;n<200&&(await w.testDb.admin.query("SELECT state FROM tess.agent_invocations WHERE invocation_id='stuck-1'")).rows[0].state!=='failed';n++)await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal((await w.testDb.admin.query("SELECT state FROM tess.agent_invocations WHERE invocation_id='stuck-1'")).rows[0].state,'failed');
  const done=await invoke(fresh,pc);assert.equal(done.state,'succeeded');
});
test('backup/restore includes five tables; later ledger removes conversa/recibo and document without resurrecting',async()=>{
  const container=process.env.DATACUBE_TESS_TEST_CONTAINER;
  // Only Tess disposable test containers (dat<N>-tess-pg, or -pgv with pgvector, required since DAT-198): the pg_dump/pg_restore wheel test inside it.
  if(!container||!/^dat[0-9]+-tess-pgv?$/.test(container))throw new Error('Use only one disposable Tess test PostgreSQL (dat<N>-tess-pg or dat<N>-tess-pgv)');
  const a=await agent(),c=await conversation(a);respond=answer;const invocation=await invoke(a,c);
  const doc=await tess.registerDocument(auth(modeler()),{id:'restore-doc',title:'Atendimento',text:'Fonte descartável para restore',classification:'internal'},'restore-doc',undefined,ctx);
  const receipt=await w.testDb.admin.query("SELECT receipt FROM fundacao.idempotency WHERE operation='tess.register.knowledge-chunk' AND key='restore-doc'");assert(!JSON.stringify(receipt.rows).includes('Fonte descartável'));
  const tables=['agents','tools','knowledge_chunks','conversations','agent_invocations','conversation_messages','conversation_summaries','semantic_indexes','semantic_chunks'];
  await w.testDb.admin.query("INSERT INTO tess.semantic_indexes(tenant_id,workspace_id,index_id,requester_id,requester_kind,purpose,name,config,state,model_digest,active_generation) VALUES($1,$2,'si-restore','ana','human','interactive','restore','{}','ready','sha256:x',1)",[A,WS]);
  await w.testDb.admin.query("INSERT INTO tess.semantic_chunks(tenant_id,workspace_id,index_id,generation,chunk_id,body,vector,embedding,embedding_space) VALUES($1,$2,'si-restore',1,'sc-restore',$3,$4,$5::public.vector,'sha256:x')",[A,WS,JSON.stringify({text:'trecho derivado',origin:{kind:'knowledge-chunk',id:doc.ref.id}}),Array(384).fill(0.01),'['+Array(384).fill(0.01).join(',')+']']);
  await w.testDb.admin.query("INSERT INTO tess.conversation_summaries(tenant_id,workspace_id,conversation_id,version,covers_to_seq,covered,text,token_count,token_method,prompt_version) VALUES($1,$2,$3,1,1,'[{\"id\":\"m\",\"seq\":1,\"contentRevision\":1}]','resumo restore',3,'estimated','tess.summary.v1')",[A,WS,c.ref.id]);
  const counts=await Promise.all(tables.map(async t=>(await w.testDb.admin.query(`SELECT count(*)::int n FROM tess.${t}`)).rows[0].n));
  const dump=`/tmp/${w.testDb.name}-tess.dump`;
  execFileSync('docker',['exec',container,'pg_dump','-U','postgres','-Fc','-f',dump,w.testDb.name]);
  for(const resource of [c.ref,doc.ref])await w.run(A,s=>s.query('INSERT INTO fundacao.deletion_ledger(tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES($1,$2,$3,$4,\'user_request\')',[A,WS,resource.kind,resource.id]));
  await assert.rejects(w.run(A,s=>s.query('INSERT INTO tess.knowledge_chunks(tenant_id,workspace_id,document_id,revision,body) VALUES($1,$2,$3,2,$4)',[A,WS,doc.ref.id,doc])),{code:'23514'});
  const rows=(await w.testDb.admin.query('SELECT * FROM fundacao.deletion_ledger ORDER BY checkpoint')).rows;
  const entries:LedgerEntry[]=rows.map(r=>({tenantId:r.tenant_id,workspaceId:r.workspace_id,ledgerId:r.ledger_id,checkpoint:Number(r.checkpoint),resourceKind:r.resource_kind,resourceId:r.resource_id,reason:r.reason,deletionRequestId:r.deletion_request_id,recordedAt:r.recorded_at.toISOString()}));
  const restored=await createTestDb({migrate:false});
  let db:ReturnType<typeof createDatabase>|undefined;
  try{
    execFileSync('docker',['exec',container,'pg_restore','-U','postgres','--exit-on-error','-d',restored.name,dump]);
    for(let n=0;n<tables.length;n++)assert.equal((await restored.admin.query(`SELECT count(*)::int n FROM tess.${tables[n]}`)).rows[0].n,counts[n]);
    const client=await restored.admin.connect();try{await reapplyLedger(client,entries);await reapplyLedger(client,entries);}finally{client.release();}
    assert.equal((await restored.admin.query('SELECT 1 FROM tess.conversations WHERE conversation_id=$1',[c.ref.id])).rows.length,0);
    assert.equal((await restored.admin.query("SELECT 1 FROM tess.semantic_chunks WHERE chunk_id='sc-restore'")).rows.length,0,'Embedding of forgotten source does not resurrect');
    for(const table of ['conversation_messages','conversation_summaries'])assert.equal((await restored.admin.query(`SELECT 1 FROM tess.${table} WHERE conversation_id=$1`,[c.ref.id])).rows.length,0,`${table} does not resuscitate`);
    assert.equal((await restored.admin.query('SELECT 1 FROM tess.agent_invocations WHERE invocation_id=$1',[invocation.ref.id])).rows.length,0);
    assert.equal((await restored.admin.query('SELECT 1 FROM tess.knowledge_chunks WHERE document_id=$1',[doc.ref.id])).rows.length,0);
    db=createDatabase({connectionString:restored.adminUrl,max:1});
    const restoredAuth:WithScope=fn=>db!.withTenant(A,async session=>{await session.query('SET LOCAL ROLE datacube_app');return fn({session,identity:ana()});});
    await refuses(tess.getConversation(restoredAuth,c.ref.id,ctx),'not_found');
    await refuses(tess.getInvocation(restoredAuth,invocation.ref.id,ctx),'not_found');
  }finally{await db?.close();await restored.drop();}
});
test('HTTP: Verified session, versions, If-Match, receipt, reading and revocation between model and tool',async()=>{
  const idp=await TestIdp.start(),unexpected:unknown[]=[];
  const identity=createIdentityService({config:idp.config()});
  const api=buildApp({modules:[tessModule,memoriesModule,modelsModule],context:{readiness:[],db:w.app,models:router,security:{identity,policy:{versionKey:w.policyKey},search:createSearchService({cursorKey:w.policyKey,policyVersionKey:w.policyKey}),catalog:w.catalog,ontology:w.ontology,actions:w.actions}},onError:e=>unexpected.push(e)});
  const grant=async(subjectId:string,groups:string[])=>w.run(A,s=>grantMembership(s,{actor:modeler().principal,requestId:'http-grant'},{workspaceId:WS,subjectId,subjectKind:'human',groups}));
  await grant('modeler',['modelers']);await grant('ana',['planners']);await grant('bob',[]);
  const call=async(method:'GET'|'POST',url:string,body?:unknown,who='ana',headers:Record<string,string>={})=>{
    const token=await idp.token({sub:who,tenant:A,workspace:WS});
    const r=await api.inject({method,url,headers:{authorization:`Bearer ${token}`,prefer:'wait=60',...headers,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{payload:JSON.stringify(body)})});
    return {status:r.statusCode,body:JSON.parse(r.body),headers:r.headers};
  };
  try{
    const unauth=await api.inject({method:'POST',url:'/v1/agents/no-agent/invocations',headers:{'content-type':'application/json'},payload:'{quebrado'});assert.equal(unauth.statusCode,401);
    const a=await agent(),c=await conversation(a);
    assert.equal((await call('GET',`/v1/agents/${a.id}`)).status,200);
    assert.equal((await call('POST',`/v1/agents/${a.id}/versions`,a,'modeler',{'idempotency-key':'http-version'})).status,400);
    const revised=await call('POST',`/v1/agents/${a.id}/versions`,{...a,instructions:'Nova versão das instruções'},'modeler',{'idempotency-key':'http-version','if-match':'"1"'});assert.equal(revised.status,201);assert.equal(revised.body.ref.version,'r2');
    assert.equal((await call('GET',`/v1/agents/${a.id}?version=r1`)).body.spec.instructions,a.instructions);
    const remembered=await call('POST','/v1/memories',{scope:'personal',binding:null,text:'Prefiro resposta objetiva',reason:'Pedido da pessoa',kind:'preference',sources:[ref('workspace',WS)],explicitRequest:true},'ana',{'idempotency-key':'http-memory'});assert.equal(remembered.status,201);
    const body={mode:'ask',conversation:c.ref,prompt:'Explique',sources:[],budget};respond=answer;
    const headers={'idempotency-key':'http-invoke','if-match':'"1"'};
    const result=await call('POST',`/v1/agents/${a.id}/invocations`,body,'ana',headers);assert.equal(result.status,200,JSON.stringify(result.body));assert(isValid('TessInvocation',result.body));assert.equal(result.body.agent.version,'r1','conversation keeps instructions versioned');
    assert.equal((await call('GET',result.headers.location as string)).status,200);
    const modelUrl=`/v1/model-invocations/${result.body.modelInvocations[0].id}`;assert.equal((await call('GET',modelUrl)).status,200);
    await w.rule(A,{policyId:'ana-agent-invocation',subject:{kind:'human',id:'ana'},resource:{kind:'agent-invocation'},operations:['read'],expiresAt:new Date(0)});
    assert.equal((await call('GET',modelUrl)).status,404,'Gross log complies with the revocation of Tess receipt');
    await w.rule(A,{policyId:'ana-agent-invocation',subject:{kind:'human',id:'ana'},resource:{kind:'agent-invocation'},operations:['read']});
    assert.equal((await call('GET',result.headers.location as string,undefined,'bob')).status,404);
    assert.equal((await call('POST',`/v1/agents/${a.id}/invocations`,{...body,tenantId:B},'ana',headers)).status,400);
    assert.equal((await call('POST',`/v1/memories/${remembered.body.ref.id}/forget`,{resources:[remembered.body.ref],reason:'user_request'},'ana',{'idempotency-key':'http-memory-forget','if-match':'"1"'})).status,200);
    assert.equal((await call('GET',modelUrl)).status,404,'gross log also loses access to forgotten font');
    const extracted=await agent({memoryExtraction:true}),ec=await conversation(extracted);
    respond=p=>((p.messages as Array<{content:string}>)[0]!.content.startsWith('Escreva somente')?'Prefiro respostas objetivas em português':answer(p));
    const er=await call('POST',`/v1/agents/${extracted.id}/invocations`,{...body,conversation:ec.ref,prompt:'Prefiro respostas objetivas em português'},'ana',{'idempotency-key':'http-extract','if-match':'"1"'});assert.equal(er.status,200);assert.equal(er.body.memoryExtraction,'completed');
    const memory=await w.testDb.admin.query("SELECT memory_id FROM tess.memories WHERE origins @> $1::jsonb ORDER BY created_at DESC LIMIT 1",[JSON.stringify([{id:ec.ref.id}])]);
    assert.equal((await call('GET',`/v1/memories/${memory.rows[0].memory_id}`)).status,200,'Memory API recognizes private source of conversation');
    // Ask first by API: the invocation to, Approve/Reject use If-Match and Idempotency-Key and return the conversation with ETag.
    const gate=await agent(),gc0=await conversation(gate),gc=await tess.patchConversation(auth(),gc0.ref.id,{approvalMode:'ask'},gc0.revision,ctx),obj=await readRef(w,ana(),'delivery:ENT-01');
    let turns=0;respond=p=>++turns===1?{toolCalls:[{name:'object',arguments:{resource:{...obj.resource,version:`r${obj.revision}`}}}]}:answer(p);
    const stopped=await call('POST',`/v1/agents/${gate.id}/invocations`,{...body,conversation:gc.ref},'ana',{'idempotency-key':'http-gate','if-match':`"${gc.revision}"`});assert.equal(stopped.status,200,JSON.stringify(stopped.body));assert.equal(stopped.body.state,'awaiting_approval');
    const waiting=await call('GET',`/v1/conversations/${gc.ref.id}`),pendingStep=waiting.body.messages.at(-1).steps[0];assert.equal(pendingStep.state,'awaiting_approval');
    const stepUrl=`/v1/conversations/${gc.ref.id}/steps/${pendingStep.id}/approve`;
    assert.equal((await call('POST',stepUrl,{},'ana',{'idempotency-key':'http-step'})).status,400,'without If-Match');
    assert.equal((await call('POST',stepUrl,{x:1},'ana',{'idempotency-key':'http-step','if-match':waiting.headers.etag as string})).status,400,'corpo fechado');
    assert.equal((await call('POST',stepUrl,{},'bob',{'idempotency-key':'http-step-bob','if-match':waiting.headers.etag as string})).status,404);
    const approved=await call('POST',stepUrl,{},'ana',{'idempotency-key':'http-step','if-match':waiting.headers.etag as string});assert.equal(approved.status,200,JSON.stringify(approved.body));
    assert(isValid('Conversation',approved.body));assert.equal(approved.body.messages.at(-1).steps[0].state,'done');assert.equal(approved.headers.etag,`"${approved.body.revision}"`);
    assert.equal(turns,2);
    const object=await readRef(w,ana(),'delivery:ENT-01'),revoked=await conversation(a);respond=()=>({toolCalls:[{name:'object',arguments:{resource:{...object.resource,version:`r${object.revision}`}}}]});
    workerMode.strict=true;onResponse=async()=>{onResponse=undefined;await w.run(A,s=>revokeMembership(s,{actor:modeler().principal,requestId:'http-revoke'},{workspaceId:WS,subjectId:'ana'}));};
    const refusal=await call('POST',`/v1/agents/${a.id}/invocations`,{...body,conversation:revoked.ref},'ana',{'idempotency-key':'http-revoked','if-match':'"1"'});assert([401,403].includes(refusal.status),JSON.stringify(refusal));
    assert.deepEqual(unexpected,[]);
  }finally{workerMode.strict=false;onResponse=undefined;await api.close();await idp.stop();}
});


test('semantica: replay of the conversation relay source and refusal to revoke',async()=>{
 await w.rule(A,{policyId:'semantic-conversation-create',subject:{kind:'human',id:'ana'},resource:{kind:'semantic-index'},operations:['create']});
 const direct=human('ana',A,['planners']);
 const origin=ref('object','delivery:ENT-01'),sourceReq={kind:'object' as const,objectId:origin.id,properties:['note']};
 const chunk:SemanticChunk={key:digest('conversation chunk'),origin,title:'Item',text:'Arquivo fictício',location:{property:'note'},classification:'restricted',digest:digest('fixture'),provenance:{source:sourceReq,objectId:origin.id,part:0}};let visible=true;
 const source:SemanticSourcePort={async expand(){return [chunk];},async revalidate(){return visible?chunk:null;}};
 const semantic=createSemanticService({source,policy:{versionKey:w.policyKey},cursorKey:w.policyKey,modelDigest:digest('conversation model')});
 const index=await w.run(A,s=>semantic.createIndex(s,direct,{name:'Arquivo',sources:[sourceReq]},'conversation-index',ctx));
 const vector=Array.from({length:384},(_,n)=>n===0?1:0),embedder={async embed(input:{texts:string[];modelDigest:string}){return {vectors:input.texts.map(()=>vector),modelDigest:input.modelDigest,truncated:input.texts.map(()=>false)};}};
 const worker={db:w.app,tenantId:A,subject:'semantic-worker',identityFor:async()=>direct,source,embedder,policy:{versionKey:w.policyKey},cursorKey:w.policyKey,modelDigest:digest('conversation model')};
 await processSemanticWork(worker);const search=await w.run(A,s=>semantic.createSearch(s,direct,{query:'arquivo',indexIds:[index.ref.id]},'conversation-search',ctx));await processSemanticWork(worker);
 const matches=await w.run(A,s=>semantic.getSearch(s,direct,search.id,ctx));assert.equal(matches.results.length,1);
 const original=tess,originalWorkers=workers;await workers.stop();tess=createTessService({policy:{versionKey:w.policyKey},router,catalog:w.catalog,ontology:w.ontology,actions:w.actions,semantic});workers=startWorkers(tess,w.app,A);
 try{respond=answer;const a=await agent(),c=await conversation(a),key=randomUUID();const result=await invoke(a,c,{sources:[matches.results[0]!.source.resource]},direct,key);assert.equal(result.sources[0]?.resource.kind,'semantic-chunk');
  visible=false;await refuses(tess.getInvocation(auth(direct),result.ref.id,ctx),'not_found');await refuses(invoke(a,c,{sources:[matches.results[0]!.source.resource]},direct,key),'not_found');
 }finally{visible=true;await workers.stop();tess=original;workers=startWorkers(original,w.app,A);void originalWorkers;}
});
