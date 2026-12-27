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
import { unwrap, createFilesService, ensureWorkspaceHome } from '@datacube/catalog';
import { adminContext } from '@datacube/runs/testing';
import { isValid,Refusal } from '@datacube/contracts-ts';
import type { Conversation,ResourceRef,TessAgentSpec } from '@datacube/contracts-ts';
import { createTessService } from '../../src/index.ts';
import { startWorkers } from './workers.ts';
import type { Workers } from './workers.ts';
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
let broken=false;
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
  destination=await canary(async(p,res)=>{if(broken){res.writeHead(503).end();return;}const output=respond(p);await onResponse?.();reply(res,chatReply(typeof output==='string'?output:JSON.stringify(output)));});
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
let calls=0;
let objectVersion='r1';
const script=(final:Record<string,unknown>)=>(p:Record<string,unknown>)=>{
  if(calls++===0)return {toolCalls:[{name:'object',arguments:{resource:ref('object','delivery:ENT-01',objectVersion)}}]};
  return {answer:'Resposta com fonte',citations:context(p).map(e=>e.source.citationId),...final};
};
const send=(agentRef:ResourceRef,c:Conversation,extra:Record<string,unknown>={},who=ana())=>tess.invoke(auth(who),agentRef.id,{mode:'ask',conversation:c.ref,prompt:'Como está a entrega ENT-01?',sources:[],budget,...extra},randomUUID(),c.revision,ctx);
// `mode` changes the mode of approval of the conversation (born in Ask first); without it the conversation becomes as it was born.
const open=async(mode:'ask'|'auto'='ask')=>{const d=await tess.defaultAgent(auth(),ctx);let c=await tess.createConversation(auth(),{agent:d.agent},randomUUID(),ctx);if(mode)c=await tess.patchConversation(auth(),c.ref.id,{approvalMode:mode},c.revision,ctx);return {d,c};};
test('standard agent is registered once, idempotent, with the ten tools',async()=>{
  const first=await tess.defaultAgent(auth(),ctx),second=await tess.defaultAgent(auth(),ctx);
  assert.deepEqual(first,second);assert.deepEqual(first.effort,['auto','low','high']);assert.equal(first.approvalMode,'ask','without preference saves the default is Ask first (DAT-296)');
  const stored=await tess.getAgent(auth(),first.agent.id,undefined,ctx);
  assert.deepEqual(stored.spec.tools.map(t=>t.name),['object','relation','saved_query','dataset','policy_search','semantic_search','memory_recall','find_tables','run_sql','propose_action']);
  assert.equal(stored.spec.memoryExtraction,true);
});
test('conversation is born with provisional title; first response record title, abstract, suggestions and real steps',async()=>{
  const object=await readRef(w,ana(),'delivery:ENT-01');objectVersion=`r${object.revision}`;
  const {d,c:fresh}=await open();
  const c=await tess.patchConversation(auth(),fresh.ref.id,{approvalMode:'auto'},fresh.revision,ctx);
  assert.match(fresh.title!,/^\d{4}-\d{2}-\d{2} \d{2}_\d{2}_\d{2}$/);assert.equal(fresh.titleSource,'provisional');assert.equal(fresh.pinned,false);assert.equal(fresh.approvalMode,'ask');
  calls=0;respond=script({title:'Entrega ENT-01',summary:'Situação da entrega',followUps:['E a ENT-02?','Mostre o histórico','Quem é o responsável?','quarta sugestão']});
  const r=await send(d.agent,c);assert(isValid('TessInvocation',r));
  const got=await tess.getConversation(auth(),c.ref.id,ctx);assert(isValid('Conversation',got));
  assert.equal(got.title,'Entrega ENT-01');assert.equal(got.titleSource,'model');assert.equal(got.summary,'Situação da entrega');
  const reply=got.messages.at(-1)!;assert.deepEqual(reply.followUps,['E a ENT-02?','Mostre o histórico','Quem é o responsável?']);assert.equal(reply.feedback,null);
  assert.equal(reply.steps?.length,1);const step=reply.steps![0]!;assert.equal(step.toolName,'object');assert.equal(step.kind,'tool');assert.equal(step.state,'done');assert.equal(step.sources.length,1);assert(step.durationMs>=0);
  assert(got.revision>c.revision);
});
test('list only Tess default agent conversations and never return empty dates',async()=>{
  const {d,c}=await open();
  const other=await conversation(await agent());
  await w.testDb.admin.query("UPDATE tess.conversations SET body=body-'createdAt'-'updatedAt' WHERE conversation_id=$1",[c.ref.id]);
  const items=(await tess.listConversations(auth(),{},ctx)).items;
  assert(items.some(i=>i.ref.id===c.ref.id));assert(!items.some(i=>i.ref.id===other.ref.id));
  for(const i of items){assert(i.createdAt&&i.updatedAt);assert(!Number.isNaN(Date.parse(i.createdAt)));}
  assert.equal(d.agent.id.startsWith('tess'),true);
});
test('without the title of the model the title comes from the question; list only of the person, fixed first, filter by title and pagination',async()=>{
  const {d,c}=await open('auto');calls=1;respond=script({});
  await send(d.agent,c);const got=await tess.getConversation(auth(),c.ref.id,ctx);
  assert.equal(got.title,'Como está a entrega ENT-01?');assert.equal(got.titleSource,'model');assert.equal(got.summary,'Como está a entrega ENT-01?');
  const page=await tess.listConversations(auth(),{},ctx);assert(page.items.length>=2);assert(isValid('ConversationSummaryPage',page));
  const pinned=await tess.patchConversation(auth(),c.ref.id,{pinned:true},got.revision,ctx);assert.equal(pinned.pinned,true);assert.equal(pinned.revision,got.revision+1);
  const after=await tess.listConversations(auth(),{},ctx);assert.equal(after.items[0]!.ref.id,c.ref.id);assert.equal(after.items[0]!.pinned,true);
  const named=await tess.patchConversation(auth(),c.ref.id,{title:'Meu Título Único',approvalMode:'auto'},pinned.revision,ctx);assert.equal(named.titleSource,'user');assert.equal(named.approvalMode,'auto');
  assert.deepEqual((await tess.listConversations(auth(),{q:'título único'},ctx)).items.map(i=>i.ref.id),[c.ref.id]);
  assert.equal((await tess.listConversations(auth(),{q:'inexistente-xyz'},ctx)).items.length,0);
  const small=await tess.listConversations(auth(),{limit:1},ctx);assert.equal(small.items.length,1);assert(small.nextCursor);
  const next=await tess.listConversations(auth(),{limit:1,cursor:small.nextCursor!},ctx);assert.notEqual(next.items[0]?.ref.id,small.items[0]!.ref.id);
  await refuses(tess.patchConversation(auth(),c.ref.id,{pinned:false},got.revision,ctx),'revision_conflict');
  await refuses(tess.patchConversation(auth(),c.ref.id,{},named.revision,ctx),'invalid_schema');
  // Private conversation: Even with a broad reading rule, someone else's list does not show this.
  await w.rule(A,{policyId:'bob-conversation',subject:{kind:'human',id:'bob'},resource:{kind:'conversation'},operations:['create','write','read','invoke']});
  assert.equal((await tess.listConversations(auth(human('bob')),{},ctx)).items.length,0);
  await refuses(tess.patchConversation(auth(human('bob')),c.ref.id,{pinned:false},named.revision,ctx),'not_found');
});
test('feedback with If-Match and Idempotency-Key; fork copy to message; forget use ledger',async()=>{
  const {d,c}=await open('auto');calls=1;respond=script({title:'Para esquecer'});await send(d.agent,c);
  const got=await tess.getConversation(auth(),c.ref.id,ctx),reply=got.messages.at(-1)!,key=randomUUID();
  const rated=await tess.feedbackMessage(auth(),c.ref.id,reply.id,{rating:'good'},got.revision,key,ctx);assert.equal(rated.messages.at(-1)!.feedback,'good');
  assert.deepEqual(await tess.feedbackMessage(auth(),c.ref.id,reply.id,{rating:'good'},got.revision,key,ctx),rated);
  // DAT-178 T6: the note is recorded with the invocation, version of each prompt and model (only ids, versions and digests).
  const saved=await auth()(({session})=>session.query<{rating:string;invocation_id:string|null;prompts:Array<{id:string;version:number;digest:string}>;models:string[]}>('SELECT rating,invocation_id,prompts,models FROM tess.message_feedback WHERE conversation_id=$1 AND message_id=$2',[c.ref.id,reply.id]));
  assert.equal(saved.rows.length,1);assert.equal(saved.rows[0]!.rating,'good');assert.ok(saved.rows[0]!.invocation_id);
  assert.ok(saved.rows[0]!.prompts.some(p=>p.id==='tess.protocol'&&/^sha256:/.test(p.digest)),'saved prompt version');
  assert.ok(saved.rows[0]!.models.length>=1,'modelo gravado');
  await refuses(tess.feedbackMessage(auth(),c.ref.id,got.messages[0]!.id,{rating:'bad'},rated.revision,randomUUID(),ctx),'not_found');
  const cleared=await tess.feedbackMessage(auth(),c.ref.id,reply.id,{rating:null},rated.revision,randomUUID(),ctx);assert.equal(cleared.messages.at(-1)!.feedback,null);
  assert.equal((await auth()(({session})=>session.query('SELECT 1 FROM tess.message_feedback WHERE conversation_id=$1',[c.ref.id]))).rows.length,0,'clear note deletes record');
  const copy=await tess.forkConversation(auth(),c.ref.id,{messageId:got.messages[0]!.id},cleared.revision,randomUUID(),ctx);
  assert.notEqual(copy.ref.id,c.ref.id);assert.equal(copy.messages.length,1);assert.equal(copy.messages[0]!.invocation,null);assert(copy.title!.endsWith('(bifurcação)'));assert.equal(copy.revision,1);
  await refuses(tess.forkConversation(auth(),c.ref.id,{messageId:'nao-existe'},cleared.revision,randomUUID(),ctx),'not_found');
  const fkey=randomUUID(),cmd={resources:[cleared.ref],reason:'user_request'};
  await refuses(tess.forgetConversation(auth(human('bob')),c.ref.id,cmd,cleared.revision,randomUUID(),ctx),'not_found');
  const receipt=await tess.forgetConversation(auth(),c.ref.id,cmd,cleared.revision,fkey,ctx);assert.equal(receipt.state,'deleted');
  assert.deepEqual(await tess.forgetConversation(auth(),c.ref.id,cmd,cleared.revision,fkey,ctx),receipt);
  await refuses(tess.getConversation(auth(),c.ref.id,ctx),'not_found');
  assert.equal((await w.run(A,s=>s.query('SELECT 1 FROM tess.conversations WHERE conversation_id=$1 UNION ALL SELECT 1 FROM tess.agent_invocations WHERE conversation_id=$1',[c.ref.id]))).rows.length,0);
  assert.equal((await w.run(A,s=>s.query("SELECT 1 FROM fundacao.deletion_ledger WHERE resource_kind='conversation' AND resource_id=$1",[c.ref.id]))).rows.length,1);
  assert(!(await tess.listConversations(auth(),{},ctx)).items.some(i=>i.ref.id===c.ref.id));
  assert.equal((await tess.getConversation(auth(),copy.ref.id,ctx)).messages.length,1);
});
test('cancel interrupts in-going invocation: cancelled receipt, nothing recorded, never successful',async()=>{
  const {d,c}=await open();
  assert.equal((await tess.cancelConversation(auth(),c.ref.id,{},c.revision,randomUUID(),ctx)).state,'idle');
  calls=1;respond=(p)=>({answer:'Resposta',citations:context(p).map(e=>e.source.citationId)});
  const object=await readRef(w,ana(),'delivery:ENT-01');
  let receipt:unknown;
  onResponse=async()=>{onResponse=undefined;receipt=await tess.cancelConversation(auth(),c.ref.id,{},c.revision,randomUUID(),ctx);};
  await refuses(send(d.agent,c,{sources:[{...object.resource,version:`r${object.revision}`}]}),'invalid_transition');
  assert.equal((receipt as {state:string}).state,'cancelled');
  const rows=await w.run(A,s=>s.query('SELECT state FROM tess.agent_invocations WHERE conversation_id=$1',[c.ref.id]));
  assert.deepEqual(rows.rows.map(r=>r.state),['cancelled']);
  assert.equal((await tess.getConversation(auth(),c.ref.id,ctx)).messages.length,0);
});
test('Ask first: reading to awaiting_approval, Approv resumes and concludes, Reject closes without running the tool',async()=>{
  const object=await readRef(w,ana(),'delivery:ENT-01');objectVersion=`r${object.revision}`;
  const {d,c}=await open();calls=0;respond=script({title:'Passo a passo'});
  const paused=await send(d.agent,c);assert(isValid('TessInvocation',paused));assert.equal(paused.state,'awaiting_approval');
  const got=await tess.getConversation(auth(),c.ref.id,ctx),shown=got.messages.at(-1)!,step=shown.steps![0]!;
  assert.equal(got.messages.length,2);assert.equal(step.state,'awaiting_approval');assert.equal(step.toolName,'object');assert(step.id);assert.equal(shown.sources.length,0,'nothing was read before Approv');
  assert.equal(calls,1,'only the first call to the model');
  assert.deepEqual((await w.run(A,s=>s.query('SELECT state FROM tess.agent_invocations WHERE conversation_id=$1',[c.ref.id]))).rows.map(r=>r.state),['awaiting_approval']);
  // The conversation gets busy; old review, another person and nonexistent step are refused.
  await refuses(send(d.agent,got),'revision_conflict');
  await refuses(tess.decideStep(auth(),c.ref.id,step.id!,'approve',got.revision-1,randomUUID(),ctx),'revision_conflict');
  await refuses(tess.decideStep(auth(human('bob')),c.ref.id,step.id!,'approve',got.revision,randomUUID(),ctx),'not_found');
  await refuses(tess.decideStep(auth(),c.ref.id,'passo-inexistente','approve',got.revision,randomUUID(),ctx),'not_found');
  const key=randomUUID(),done=await tess.decideStep(auth(),c.ref.id,step.id!,'approve',got.revision,key,ctx,30000);
  assert(isValid('Conversation',done));assert.equal(done.messages.length,2);const reply=done.messages.at(-1)!;
  assert.equal(reply.content,'Resposta com fonte');assert.equal(reply.steps![0]!.state,'done');assert.equal(reply.steps![0]!.sources.length,1);assert.equal(reply.sources.length,1);assert.equal(done.title,'Passo a passo');
  assert.equal(calls,2);assert.deepEqual((await w.run(A,s=>s.query('SELECT state,checkpoint FROM tess.agent_invocations WHERE conversation_id=$1',[c.ref.id]))).rows.map(r=>[r.state,r.checkpoint]),[['succeeded',{historyOriginsVerified:true}]],'in conclusion, it is only proof of origin, without the resumption content.');
  assert.equal((await tess.decideStep(auth(),c.ref.id,step.id!,'approve',got.revision,key,ctx)).revision,done.revision,'repeat same key does not run again');
  assert.equal(calls,2);
  await refuses(tess.decideStep(auth(),c.ref.id,step.id!,'approve',done.revision,randomUUID(),ctx),'not_found');
  // Reject: closes without reading the source and without new cost; the conversation resumes accepting messages.
  const second=await open();calls=0;respond=script({});
  const stopped=await send(second.d.agent,second.c);assert.equal(stopped.state,'awaiting_approval');
  const before=await tess.getConversation(auth(),second.c.ref.id,ctx),pending=before.messages.at(-1)!.steps![0]!;
  const rejected=await tess.decideStep(auth(),second.c.ref.id,pending.id!,'reject',before.revision,randomUUID(),ctx);
  const last=rejected.messages.at(-1)!;assert.match(last.content,/rejected/);assert.equal(last.steps![0]!.state,'failed');assert.equal(last.sources.length,0);assert.equal(calls,1);
  assert.deepEqual((await w.run(A,s=>s.query('SELECT state,checkpoint FROM tess.agent_invocations WHERE conversation_id=$1',[second.c.ref.id]))).rows.map(r=>[r.state,r.checkpoint]),[['cancelled',null]]);
  calls=1;const again=await send(second.d.agent,rejected);assert.equal(again.state,'succeeded');
  // Cancel an invocation that awaits approval ends the step.
  const third=await open();calls=0;respond=script({});await send(third.d.agent,third.c);
  const waiting=await tess.getConversation(auth(),third.c.ref.id,ctx),receipt=await tess.cancelConversation(auth(),third.c.ref.id,{},waiting.revision,randomUUID(),ctx);
  assert.equal(receipt.state,'cancelled');assert.equal(receipt.invocation!.version,'r1');
  assert.equal((await tess.getConversation(auth(),third.c.ref.id,ctx)).messages.at(-1)!.steps![0]!.state,'failed');
});
test('Auto-approve runs the readings straight, nonstop',async()=>{
  const object=await readRef(w,ana(),'delivery:ENT-01');objectVersion=`r${object.revision}`;
  const {d,c}=await open('auto');calls=0;respond=script({});
  const ran=await send(d.agent,c);assert.equal(ran.state,'succeeded');assert.equal((await tess.getConversation(auth(),c.ref.id,ctx)).messages.at(-1)!.steps![0]!.state,'done');
});
test('the panel sends empty egressHosts: Tess still responds, hosts come from the registration and not from the client',async()=>{
  const {d,c}=await open('auto');calls=0;respond=script({});
  const ran=await send(d.agent,c,{budget:{...budget,egressHosts:[]},prompt:'Oi Tess'});assert.equal(ran.state,'succeeded');
});
test('only change in messages conflict with the answer; fix during response is recorded on the current revision',async()=>{
  const {d,c}=await open('auto');calls=1;respond=answer;
  onResponse=async()=>{onResponse=undefined;await tess.patchConversation(auth(),c.ref.id,{pinned:true},c.revision,ctx);};
  const result=await send(d.agent,c);assert.equal(result.state,'succeeded');
  const got=await tess.getConversation(auth(),c.ref.id,ctx);
  assert.equal(got.pinned,true);assert.equal(got.messages.length,2);assert.equal(got.revision,c.revision+2,'the response records about the current review');assert.equal(got.ref.version,`r${got.revision}`);
  assert.equal(got.contentRevision,(c.contentRevision??0)+1);
  // Feedback doesn't mess with the content review.
  const rated=await tess.feedbackMessage(auth(),c.ref.id,got.messages.at(-1)!.id,{rating:'good'},got.revision,randomUUID(),ctx);assert.equal(rated.contentRevision,got.contentRevision);assert.equal(rated.revision,got.revision+1);
});
test('agent pattern does not require creation of the person; forgotten returns with another id; preference of approval follows the person',async()=>{
  await w.rule(A,{policyId:'cleo-read',subject:{kind:'human',id:'cleo'},resource:{kind:'agent'},operations:['read']});
  const cleo=human('cleo');const first=await tess.defaultAgent(auth(cleo),ctx);assert.equal(first.agent.id,'tess');assert.equal(first.approvalMode,'ask','before you choose, Ask first');
  await w.run(A,s=>s.query("INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts,tess_approval_mode) VALUES($1,$2,'cleo','system','en','UTC','locale','{}','auto')",[A,WS]));
  assert.equal((await tess.defaultAgent(auth(cleo),ctx)).approvalMode,'auto','Who chose Auto-approve continues in auto');
  await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger(tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES($1,$2,'agent','tess','administrative')",[A,WS]);
  const again=await tess.defaultAgent(auth(cleo),ctx);assert.equal(again.agent.id,'tess-2');
});
test('instructions: Workspace file read by path, with ACL, limit of 20,000 characters and without scanning folders',async()=>{
  const seed=adminContext(A,WS);
  await w.run(A,async s=>{
    for(const subjectId of ['ana','bob'])await grantMembership(s,seed,{workspaceId:WS,subjectId,subjectKind:'human',groups:[]});
    await ensureWorkspaceHome(s,WS,{subjectId:'ana',email:'ana@example.invalid'},{principal:seed.actor,requestId:'seed'});
  });
  for(const subject of [{kind:'human' as const,id:'ana'},{kind:'service' as const,id:'svc-tess'}])
    for(const kind of ['file','folder'])await w.rule(A,{policyId:`${subject.id}-${kind}-instr`,subject,resource:{kind},operations:['create','read','write']});
  const home=(await w.testDb.admin.query("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND workspace_role='home' AND owner_subject_id='ana'",[A,WS])).rows[0].asset_id as string;
  const files=createFilesService(w.catalog);
  await w.run(A,async s=>unwrap(await files.create(s,ana(),{name:'.assistant_instructions.md',parentId:home,content:'Responda sempre em tabelas. '+'palavra '.repeat(4000)},randomUUID(),ctx)));
  // A similar file in the folder does not count: just the exact path.
  await w.run(A,async s=>unwrap(await files.create(s,ana(),{name:'.assistant_instructions.md.bak',parentId:home,content:'NAO-DEVE-APARECER'},randomUUID(),ctx)));
  let seen='';respond=p=>{seen=JSON.stringify(p.messages);return {answer:'Ok',citations:[]};};
  const {d,c}=await open('auto');calls=1;await send(d.agent,c);
  assert.match(seen,/Instruções do pessoa/);assert.match(seen,/Responda sempre em tabelas/);
  const words=(seen.match(/palavra /g)??[]).length;assert(words>=2480&&words<=2500,`reads up to 20,000 characters (${words} words)`);assert(!seen.includes('NAO-DEVE-APARECER'));
  // Without file (or access), nothing is injected and nothing fails.
  for(const kind of ['conversation','agent','tool','model','model-invocation','agent-invocation','memory'])await w.rule(A,{policyId:`bob-${kind}-instr`,subject:{kind:'human',id:'bob'},resource:{kind},operations:['create','write','read','invoke']});
  seen='';const bob=await tess.createConversation(auth(human('bob')),{agent:d.agent},randomUUID(),ctx);
  await tess.invoke(auth(human('bob')),d.agent.id,{mode:'ask',conversation:bob.ref,prompt:'Oi',sources:[],budget},randomUUID(),bob.revision,ctx).catch(()=>{});
  assert(!seen.includes('Responda sempre em tabelas'),'Ana\'s instructions don\'t leak to someone else');
});
test('cancel: run with expired lease (dead worker) turns cancel_requested and the next worker concludes as cancelled, with the version of the receipt',async()=>{
  const {c}=await open();
  await w.testDb.admin.query("INSERT INTO tess.agent_invocations(tenant_id,workspace_id,invocation_id,subject_id,conversation_id,idempotency_key,input_digest,state,attempt,lease_owner,lease_until) VALUES($1,$2,'stale-1','ana',$3,'stale-key','sha256:'||repeat('0',64),'running',1,'ghost',clock_timestamp()+interval '1 hour')",[A,WS,c.ref.id]);
  assert.equal((await tess.listConversations(auth(),{},ctx)).items.find(i=>i.ref.id===c.ref.id)!.running,true,'the state, not the clock, says it\'s on the way');
  const live=await tess.cancelConversation(auth(),c.ref.id,{},c.revision,randomUUID(),ctx);assert.equal(live.state,'cancelled');assert.deepEqual(live.invocation,{...live.invocation!,id:'stale-1',version:'r1'});
  assert.equal((await w.testDb.admin.query("SELECT state FROM tess.agent_invocations WHERE invocation_id='stale-1'")).rows[0].state,'cancel_requested','the living owner still holds the lease');
  await w.testDb.admin.query("UPDATE tess.agent_invocations SET lease_until=clock_timestamp()-interval '1 second' WHERE invocation_id='stale-1'");
  for(let n=0;n<200&&(await w.testDb.admin.query("SELECT state FROM tess.agent_invocations WHERE invocation_id='stale-1'")).rows[0].state!=='cancelled';n++)await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal((await w.testDb.admin.query("SELECT state FROM tess.agent_invocations WHERE invocation_id='stale-1'")).rows[0].state,'cancelled');
  const idle=await tess.cancelConversation(auth(),c.ref.id,{},c.revision,randomUUID(),ctx);assert.equal(idle.state,'idle');assert.equal(idle.invocation,null);
});
test('migration 0034 accepts cancelled state',async()=>{
  const r=await w.testDb.admin.query("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname='agent_invocations_state_check'");
  assert.match(r.rows[0].def,/cancelled/);
});
test('answer language: without preference the language of the question is worth; the preference of the person enters the prompt; language free text does not pass',async()=>{
  let seen='';respond=p=>{seen=JSON.stringify(p.messages);return {answer:'Ok',citations:[]};};
  const ambiguous='Como esta ENT-01?'; // the words exist in Portuguese and Spanish
  const {d,c}=await open('auto');calls=1;await send(d.agent,c,{prompt:ambiguous});
  assert.match(seen,/LANGUAGE RULE: write \\"answer\\" and every free-text field in the language of the latest question/,'ambiguous question (match pt/es): general rule, no forced language');
  assert(!seen.includes('Reply in'),'tie: no short instruction');
  { const second=await open('auto');seen='';calls=1;await send(second.d.agent,second.c,{prompt:'Qual o status da entrega ENT-01?'});
    assert.match(seen,/in Portuguese [(]pt[)]/,'question in Portuguese: idioma detect');assert(seen.includes('Responda em português.'),'short instruction in question'); }
  assert.match(seen,/idioma da pessoa/,'the agent text has to answer in the question language');assert(!/em português do Brasil/.test(seen),'nothing force Portuguese');
  await w.run(A,s=>s.query("INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts) VALUES($1,$2,'ana','system','es','UTC','locale','{}')",[A,WS]));
  try{
    const second=await open('auto');seen='';calls=1;await send(second.d.agent,second.c,{prompt:ambiguous});
    assert.match(seen,/LANGUAGE RULE: write \\"answer\\" and every free-text field in Spanish \(es\)/,'preference enters the system prompt');
    assert(!seen.includes('Portuguese (pt)'),'preferably not worth the detected language');
    assert.match(seen,/Como esta ENT-01\?/,'the question follows how it came');
  }finally{await w.testDb.admin.query("DELETE FROM fundacao.preferences WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id='ana'",[A,WS]);}
});
test('requested language: "answered in English" records for the person, is valid in another conversation in Portuguese, self-clean and the other person is not affected',async()=>{
  const seenOf=async(who:ReturnType<typeof ana>,prompt:string)=>{let seen='';respond=p=>{seen=JSON.stringify(p.messages);return {answer:'Ok',citations:[]};};
    const d=await tess.defaultAgent(auth(who),ctx);let c=await tess.createConversation(auth(who),{agent:d.agent},randomUUID(),ctx);c=await tess.patchConversation(auth(who),c.ref.id,{approvalMode:'auto'},c.revision,ctx);
    calls=1;await send(d.agent,c,{prompt},who);return seen;};
  const stored=async(subject:string)=>(await w.testDb.admin.query("SELECT tess_reply_language AS l,revision FROM fundacao.preferences WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3",[A,WS,subject])).rows[0] as {l:string|null;revision:number}|undefined;
  const modeler=asTess('modeler');
  try{
    let seen=await seenOf(ana(),'Por favor, responda em inglês daqui em diante.');
    assert.equal((await stored('ana'))?.l,'en','the application records');
    assert.match(seen,/in English [(]en[)]/);assert(seen.includes('Reply in English.'));assert(seen.includes('confirming that from now on'),'confirmation is requested from the model');
    const audited=await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation='tess.preferences.reply_language'");
    assert(audited.rows[0].n>=1,'audited change');
    seen=await seenOf(ana(),'Qual o status da entrega ENT-01 e quantos pedidos atrasaram?');
    assert.match(seen,/LANGUAGE RULE: write \\"answer\\" and every free-text field in English \(en\)/,'another conversation, in Portuguese: it comes out in English');assert(seen.includes('Reply in English.'));assert(!seen.includes('Responda em português.'));
    assert(!seen.includes('confirming that from now on'),'only the application confirms');
    seen=await seenOf(modeler,'Qual o status da entrega ENT-01 e quantos pedidos atrasaram?');
    assert.equal(await stored('modeler').then(r=>r?.l??null),null,'the other person is not affected');assert.match(seen,/in Portuguese [(]pt[)]/);
    seen=await seenOf(ana(),'Só esta resposta em espanhol, por favor: qual o status da entrega ENT-01?');
    assert.equal((await stored('ana'))?.l,'en','All at once don\'t record');assert.match(seen,/in Spanish [(]es[)]/);
    seen=await seenOf(ana(),'Pode voltar a responder na minha língua?');
    assert.equal((await stored('ana'))?.l,'auto','rewind to auto');
    seen=await seenOf(ana(),'Qual o status da entrega ENT-01 e quantos pedidos atrasaram?');
    assert.match(seen,/in Portuguese [(]pt[)]/);assert(seen.includes('Responda em português.'));
  }finally{await w.testDb.admin.query("DELETE FROM fundacao.preferences WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id IN ('ana','modeler')",[A,WS]);}
});
test('language (IDI-01 and panel evaluation path): question in English/Spanish reaches the provider with the rule in system and "Reply in English." in server messages',async()=>{
  // Same path as evals/qualidade/run.mjs (language area = global panel): default agent, POST invocation mode ask, no context, no fonts, with a tool before response.
  const bodies:string[]=[];
  for(const [prompt,rule,hint] of [['How many orders have the status delayed? Answer in one sentence.','English (en)','Reply in English.'],['¿Cuántos pedidos tienen el estado delayed? Responde en una frase.','Spanish (es)','Responde en español.']] as const){
    bodies.length=0;calls=0;
    respond=p=>{bodies.push(JSON.stringify(p));return calls++===0?{toolCalls:[{name:'object',arguments:{resource:ref('object','delivery:ENT-01',objectVersion)}}]}:{answer:'4',citations:context(p).map(e=>e.source.citationId)};};
    const {d,c}=await open('auto');
    await send(d.agent,c,{prompt});
    assert(bodies.length>=2,'at least two calls to the model (tool and response)');
    for(const [n,body] of bodies.entries()){
      const sent=JSON.parse(body) as {messages:Array<{role:string;content:string}>};
      const system=sent.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');
      assert(system.includes('LANGUAGE RULE: write "answer" and every free-text field in '+rule),`${n} call: rule in the system`);
      const lastUser=sent.messages.filter(m=>m.role==='user').at(-1)!.content;
      assert(lastUser.includes(hint),`${n} call: short instruction in the last message of the server (${lastUser.slice(-120)})`);
    }
  }
});
test('language: person with pt-BR preference who asks in English receives rule and instruction in English (preferential only with ambiguous question)',async()=>{
  await w.run(A,s=>s.query("INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts) VALUES($1,$2,'ana','system','pt-BR','UTC','locale','{}') ON CONFLICT (tenant_id,workspace_id,subject_id) DO UPDATE SET locale='pt-BR'",[A,WS]));
  try{
    const bodies:string[]=[];calls=0;respond=p=>{bodies.push(JSON.stringify(p));return {answer:'4',citations:[]};};
    const {d,c}=await open('auto');
    await send(d.agent,c,{prompt:'How many orders have the status delayed? Answer in one sentence.'});
    const sent=JSON.parse(bodies[0]!) as {messages:Array<{role:string;content:string}>};
    const system=sent.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');
    assert(system.includes('every free-text field in English (en)'),'system rule in English, not pt-BR');
    assert(!system.includes('pt-BR'),'preference does not leak to the system when the question is clear');
    assert(sent.messages.at(-1)!.content.endsWith('Reply in English.'));
  }finally{await w.testDb.admin.query("DELETE FROM fundacao.preferences WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id='ana'",[A,WS]);}
});
test('DAT-338: question that does not fit in any model has its own reason in the receipt and answer, not to mention access',async()=>{
  await w.testDb.admin.query("UPDATE tess.models SET context_tokens=64 WHERE tenant_id=$1 AND model_id='model'",[A]);
  try{
    const {d,c}=await open('auto');calls=1;
    await assert.rejects(send(d.agent,c),(e:unknown)=>e instanceof Refusal&&e.status===422&&e.code==='capability_unsupported'&&JSON.stringify(e.details)===JSON.stringify([{field:'routing.context',reason:'unsupported'}]));
    const id=(await w.testDb.admin.query("SELECT invocation_id FROM tess.agent_invocations WHERE tenant_id=$1 AND conversation_id=$2",[A,c.ref.id])).rows[0].invocation_id as string;
    const receipt=await tess.getInvocation(auth(),id,ctx);
    assert.equal(receipt.state,'failed');assert.deepEqual(receipt.error,{code:'context_too_large'});assert(isValid('TessInvocationReceipt',receipt));
  }finally{await w.testDb.admin.query("UPDATE tess.models SET context_tokens=200000 WHERE tenant_id=$1 AND model_id='model'",[A]);}
});

test('DAT-341: barred model and failed provider have their own code on receipt',async()=>{
  const code=async(prepare:string,restore:string)=>{
    await w.testDb.admin.query(prepare,[A]);
    try{
      const {d,c}=await open('auto');calls=1;await assert.rejects(send(d.agent,c),Refusal);
      const id=(await w.testDb.admin.query("SELECT invocation_id FROM tess.agent_invocations WHERE tenant_id=$1 AND conversation_id=$2",[A,c.ref.id])).rows[0].invocation_id as string;
      const receipt=await tess.getInvocation(auth(),id,ctx);assert(isValid('TessInvocationReceipt',receipt));return receipt.error?.code;
    }finally{await w.testDb.admin.query(restore,[A]);}
  };
  assert.equal(await code('UPDATE tess.models SET allowed=false WHERE tenant_id=$1','UPDATE tess.models SET allowed=true WHERE tenant_id=$1'),'model_unavailable');
  broken=true;
  try{assert.equal(await code('SELECT $1::text','SELECT $1::text'),'model_failed');}finally{broken=false;}
});
