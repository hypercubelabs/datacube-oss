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
import { createTessService } from '../../src/index.ts';
import { writeMessages } from '../../src/conversation-messages.ts';
import { summaryInstructions } from '../../src/conversation-context.ts';
import { startWorkers,workerMode } from './workers.ts';
import type { Workers } from './workers.ts';
import type {SemanticChunk,SemanticSourcePort} from '../../src/index.ts';
import type { TessService } from '../../src/index.ts';
import { A,B,WS,buildWorld,modeler,human,asTess,ctx,footprint,readRef,everyDeliveryColumn,day,str } from '../../../../actions/test/pg/world.ts';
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
const msg=(i:number,role:'user'|'assistant',content:string,sources:unknown[]=[])=>({id:`seed-${i}`,role,content,invocation:null,sources});
/** It sows direct messages in the table itself (like a long history), with conservative counting by bytes. */
async function seed(c:Conversation,n:number,content:(i:number)=>string,from=1){
  for(let i=from;i<from+n;i++){const m=msg(i,i%2?'user':'assistant',content(i));await w.testDb.admin.query("INSERT INTO tess.conversation_messages(tenant_id,workspace_id,conversation_id,seq,message_id,role,body,token_count,token_method) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'estimated')",[A,WS,c.ref.id,i,m.id,m.role,m,Math.ceil(Buffer.byteLength(m.content)/3)+4]);}
}
type Msg={role:string;content:string};
let seen:Msg[]=[];
const count=async(table:string,c:Conversation)=>(await w.testDb.admin.query(`SELECT count(*)::int n FROM tess.${table} WHERE conversation_id=$1`,[c.ref.id])).rows[0].n as number;
const isSummaryCall=(p:Record<string,unknown>)=>(p.messages as Msg[])[0]!.content===summaryInstructions;
const next=async(a:TessAgentSpec,c:Conversation,prompt:string,extra:Record<string,unknown>={})=>{const cur=await tess.getConversation(auth(),c.ref.id,ctx);return tess.invoke(auth(),a.id,{mode:'ask',conversation:cur.ref,prompt,sources:[],budget,...extra},randomUUID(),cur.revision,ctx);};

test('T5 messages: own table, JSONB without messages, without a limit 100 and paged reading',async()=>{
  const a=await agent(),c=await conversation(a);respond=answer;
  const first=await invoke(a,c);assert.equal(first.state,'succeeded');
  assert.equal(await count('conversation_messages',c),2);
  const body=(await w.testDb.admin.query('SELECT body FROM tess.conversations WHERE conversation_id=$1',[c.ref.id])).rows[0].body;
  assert.deepEqual(body.messages,[],'the guard body only metadata');
  let current=await tess.getConversation(auth(),c.ref.id,ctx);
  assert.equal(current.messages.length,2);assert.equal(current.messageCount,2);assert(isValid('Conversation',current));
  // Long history: before the 101st item was refused with quota_exceeded.
  await seed(c,200,i=>`mensagem ${i}`,3);
  current=await tess.getConversation(auth(),c.ref.id,ctx);
  assert.equal(current.messages.length,100);assert.equal(current.messageCount,202);
  assert.equal((await next(a,c,'Mais uma')).state,'succeeded');
  let page=await tess.listConversationMessages(auth(),c.ref.id,{limit:100},ctx);
  assert.equal(page.total,204);assert.equal(page.items.length,100);assert(page.nextBefore);
  const ids=new Set(page.items.map(m=>m.id));
  page=await tess.listConversationMessages(auth(),c.ref.id,{limit:100,before:page.nextBefore!},ctx);
  assert.equal(page.items.length,100);assert(page.items.every(m=>!ids.has(m.id)));
  page=await tess.listConversationMessages(auth(),c.ref.id,{limit:100,before:page.nextBefore!},ctx);
  assert.equal(page.items.length,4);assert.equal(page.nextBefore,null);
  // Bifurcating a message outside the recent window copies the entire conversation to her, not just the last 100.
  const old=page.items[3]!,live=await tess.getConversation(auth(),c.ref.id,ctx);
  const fork=await tess.forkConversation(auth(),c.ref.id,{messageId:old.id},live.revision,randomUUID(),ctx);
  assert.equal(fork.messageCount,4);assert.equal(fork.messages.at(-1)!.id,old.id);
  const last=await tess.getConversation(auth(),c.ref.id,ctx);
  const whole=await tess.forkConversation(auth(),c.ref.id,{messageId:last.messages.at(-1)!.id},last.revision,randomUUID(),ctx);
  assert.equal(whole.messageCount,204);
  await refuses(tess.listConversationMessages(auth(),c.ref.id,{limit:101},ctx));
  await refuses(tess.listConversationMessages(auth(asTess('bob')),c.ref.id,{limit:10},ctx),'not_found');
});

test('T5 context: abstract enters the place of what was left behind, with references and without copying text',async()=>{
  const a=await agent(),c=await conversation(a);
  await seed(c,40,i=>`${i}: `+'dado de contexto '.repeat(220));// ~3,9 thousand bytes 的 1,3 thousand tokens each: goes from the history budget
  respond=p=>isSummaryCall(p)?'Resumo: foram discutidos pedidos e atendimento.':answer(p);
  assert.equal((await invoke(a,c)).state,'succeeded');
  const s1=await w.testDb.admin.query("SELECT version,covers_to_seq,state,jsonb_array_length(covered) n,covered::text AS covered FROM tess.conversation_summaries WHERE conversation_id=$1",[c.ref.id]);
  assert.equal(s1.rows.length,1);assert.equal(s1.rows[0].state,'active');assert(s1.rows[0].n>=30);assert(!s1.rows[0].covered.includes('dado de contexto'));
  let main:Msg[]=[];
  respond=p=>{if(isSummaryCall(p))return 'Resumo atualizado: pedidos e atendimento.';main=p.messages as Msg[];return answer(p);};
  assert.equal((await next(a,c,'E agora?')).state,'succeeded');
  assert(main.some(m=>m.content.startsWith('Resumo da conversa anterior')&&m.content.includes('pedidos e atendimento')));
  assert(!main.some(m=>m.content.startsWith('Aviso:')),'with summary there is no degradation');
  const covered=Number(s1.rows[0].covers_to_seq);
  assert(!main.some(m=>/^[0-9]+: dado/.test(m.content)&&Number(m.content.split(':')[0])<=covered),'abstract-covered messages do not return to prompt');
  assert(main.reduce((n,m)=>n+Buffer.byteLength(m.content),0)<60000);
});

test('DAT-303 history revaliates the sources of the saved question and leaves out the messages left without proof',async()=>{
  const {agent:globalAgent}=await tess.defaultAgent(auth(),ctx);
  const c=await tess.createConversation(auth(),{agent:globalAgent},randomUUID(),ctx);
  const object=await readRef(w,ana(),'delivery:ENT-01');
  const resource={...object.resource,version:`r${object.revision}`};
  await seed(c,2,i=>i===1?'pergunta legada sem prova de origem':'resposta legada sem prova de origem');
  await w.testDb.admin.query("UPDATE tess.conversations SET body=body||$2::jsonb WHERE conversation_id=$1",[c.ref.id,JSON.stringify({title:'título sintético do modelo',titleSource:'model',summary:'resumo sintético de listagem'})]);
  await w.testDb.admin.query("INSERT INTO tess.conversation_summaries(tenant_id,workspace_id,conversation_id,version,covers_to_seq,covered,text,token_count,token_method,prompt_version) VALUES($1,$2,$3,1,2,$4,'resumo sintético sem prova de origem',12,'estimated','tess.summary.v1')",[A,WS,c.ref.id,JSON.stringify([{id:'seed-2',seq:2,contentRevision:1}])]);

  const tessOnly={...ctx,tokenScopes:[{family:'tess',access:'write'}] as const};
  const broader={...ctx,tokenScopes:[...tessOnly.tokenScopes,{family:'ontologia',access:'read'}] as const};
  const scopedView=(scope:Parameters<typeof tess.getConversation>[2])=>tess.getConversation(auth(),c.ref.id,scope);
  const readPage=(scope:Parameters<typeof tess.listConversationMessages>[3])=>tess.listConversationMessages(auth(),c.ref.id,{limit:20},scope);
  let prompt='';
  respond=p=>{prompt=JSON.stringify(p.messages);return answer(p);};
  const send=async(text:string,scope:Parameters<typeof tess.invoke>[5],sources:ResourceRef[]=[])=>{
    const current=await scopedView(scope);
    const result=await tess.invoke(auth(),globalAgent.id,{mode:'ask',conversation:current.ref,prompt:text,sources,budget},randomUUID(),current.revision,scope);
    assert.equal(result.state,'succeeded');
  };
  const attached='Pergunta sintética com fonte anexada';
  const plain='Pergunta nova sem fonte anexada';

  await send(attached,broader,[resource]);
  const withSource=(await scopedView(broader)).messages.find(message=>message.content===attached);
  assert.deepEqual(withSource?.sources.map(source=>source.resource),[resource]);
  assert(!(await scopedView(tessOnly)).messages.some(message=>message.content===attached));
  const storedSession=await scopedView(ctx);
  assert(storedSession.messages.some(message=>message.content==='pergunta legada sem prova de origem'));
  assert(isValid('Conversation',JSON.parse(JSON.stringify(storedSession))),'internal proof is outside the public contract');
  assert.equal((await scopedView(tessOnly)).summary,undefined);
  assert.equal((await scopedView(tessOnly)).title,'Conversa');
  assert.equal((await tess.listConversations(auth(),{q:'sintético do modelo'},tessOnly)).items.length,0);
  assert((await tess.listConversations(auth(),{q:'sintético do modelo'},ctx)).items.some(item=>item.ref.id===c.ref.id));

  await send(plain,broader);
  assert(prompt.includes(attached));
  assert.doesNotMatch(prompt,/pergunta legada|resposta legada|resumo sintético sem prova/);
  assert.deepEqual((await readPage(broader)).items.map(message=>message.content),[attached,plain]);
  assert.deepEqual((await readPage(tessOnly)).items.map(message=>message.content),[plain]);
  await send('Continuação com token Tess',tessOnly);
  assert(prompt.includes(plain));
  assert(!prompt.includes(attached));

  const rule={policyId:'planners-delivery-read',subject:{kind:'group' as const,id:'planners'},resource:{kind:'object-type',id:'delivery'},operations:['read'],allowedColumns:everyDeliveryColumn};
  await w.rule(A,{...rule,expiresAt:new Date(0)});
  try{
    assert(!(await scopedView(broader)).messages.some(message=>message.content===attached));
    assert(!(await readPage(broader)).items.some(message=>message.content===attached));
    await send('Continuação após a revogação',broader);
    assert(prompt.includes(plain));
    assert(!prompt.includes(attached));
  }finally{await w.rule(A,rule);}
  assert.equal(await count('conversation_summaries',c),1,'legacy summary remains stored');
});

test('T5 without possible summary: explicit warning and audit of messages that did not fit',async()=>{
  const a=await agent(),c=await conversation(a);
  await seed(c,12,i=>`${i}: `+'x'.repeat(4000));
  let main:Msg[]=[];
  respond=p=>{if(isSummaryCall(p))return ' ';main=p.messages as Msg[];return answer(p);};
  assert.equal((await invoke(a,c)).state,'succeeded');
  assert(main.some(m=>m.content.startsWith('Aviso:')&&/mensagem\(ns\) anterior\(es\)/.test(m.content)));
  assert.equal(await count('conversation_summaries',c),0);
  const audit=await w.testDb.admin.query("SELECT 1 FROM fundacao.audit WHERE operation='tess.conversation.context_degraded'");
  assert(audit.rows.length>=1);
});

test('T5 summary: fixing covered message invalidates; forgetting the conversation takes messages and abstracts',async()=>{
  const a=await agent(),c=await conversation(a);
  await seed(c,10,i=>`mensagem ${i}`);
  await w.testDb.admin.query("INSERT INTO tess.conversation_summaries(tenant_id,workspace_id,conversation_id,version,covers_to_seq,covered,text,token_count,token_method,prompt_version) VALUES($1,$2,$3,1,5,$4,'resumo',3,'estimated','tess.summary.v1')",[A,WS,c.ref.id,JSON.stringify([{id:'seed-1',seq:1,contentRevision:1}])]);
  await w.run(A,s=>writeMessages({s,ws:WS,id:c.ref.id},[{...msg(2,'assistant','mensagem 2'),feedback:'good'} as never]));
  assert.equal((await w.testDb.admin.query("SELECT state FROM tess.conversation_summaries WHERE conversation_id=$1",[c.ref.id])).rows[0].state,'active','metadata does not invalidate');
  await w.run(A,s=>writeMessages({s,ws:WS,id:c.ref.id},[msg(3,'user','mensagem 3 corrigida') as never]));
  assert.equal((await w.testDb.admin.query("SELECT state FROM tess.conversation_summaries WHERE conversation_id=$1",[c.ref.id])).rows[0].state,'invalidated');
  assert.equal((await w.testDb.admin.query("SELECT content_revision FROM tess.conversation_messages WHERE conversation_id=$1 AND message_id='seed-3'",[c.ref.id])).rows[0].content_revision,2);
  await w.run(A,s=>s.query("INSERT INTO fundacao.deletion_ledger(tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES($1,$2,'conversation',$3,'user_request')",[A,WS,c.ref.id]));
  assert.equal(await count('conversation_messages',c),0);assert.equal(await count('conversation_summaries',c),0);
  await refuses(tess.getConversation(auth(),c.ref.id,ctx),'not_found');
});

test('T5 repeated source between messages enters once in context',async()=>{
  const a=await agent(),c=await conversation(a);
  const doc=await tess.registerDocument(auth(modeler()),{id:'t5-doc',title:'Atendimento',text:'Fonte repetida',classification:'internal'},randomUUID(),undefined,ctx);
  respond=p=>{if(isSummaryCall(p))return 'Resumo.';seen=p.messages as Msg[];return answer(p);};
  assert.equal((await invoke(a,c,{sources:[doc.ref]})).state,'succeeded');
  assert.equal((await next(a,c,'De novo',{sources:[doc.ref]})).state,'succeeded');
  assert.equal((await next(a,c,'E outra vez',{sources:[doc.ref]})).state,'succeeded');
  const evidence=context({messages:seen});
  assert.equal(evidence.filter(e=>e.source.resource.id===doc.ref.id).length,1,'font appears only once');
});
