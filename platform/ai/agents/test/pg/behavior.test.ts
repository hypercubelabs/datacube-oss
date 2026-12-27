import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {Refusal,isValid} from '@datacube/contracts-ts';
import {unwrap,Denied} from '@datacube/catalog';
import {createModelRouter,createLlamaTransport} from '@datacube/ai-router';
import type {WithScope} from '@datacube/ai-router';
import {canary,reply,chatReply,labEgress} from '@datacube/ai-router/testing';
import {createAssistantService,createTessService,loadCapabilityCatalog,writeActivation,readCapabilityProposal} from '@datacube/ai-tess';
import {createCloudTransport} from '@datacube/ai-router';
import {publishPolicy,createPermissionsService,PermissionDenied} from '@datacube/policy';
import {grantMembership} from '@datacube/identity';
import {adminContext} from '@datacube/runs/testing';
import {buildWorld,A,B,WS,identityOf,ordersSchema} from '../../../../queries/test/pg/world.ts';
import type {QueriesWorld} from '../../../../queries/test/pg/world.ts';
import {createTessAgentsService,maxDefinitionContextChars,tessAgentPermissionTarget} from '../../src/index.ts';
import type {Options} from '../../src/index.ts';
import {createIdentityService} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {createSearchService} from '@datacube/search';
import {buildApp} from '../../../../api/src/index.ts';
import {startWorkers} from '../../../tess/test/pg/workers.ts';
import tessAgentsModule from '../../../../api/src/modules/tess-agents.ts';
let w:QueriesWorld,datasetId:string,otherId:string;
const ctx={requestId:'agents-behavior'},ana=()=>identityOf(A,'ana'),bob=()=>identityOf(A,'bob');
let generations=0,mode:'safe'|'outside'='safe',receiptsReadable=true;
const definition=(name='Analista')=>({name,description:'Pedidos',instructions:'Use somente as tabelas selecionadas',sqlExamples:[{question:'Pedidos',sql:'SELECT id FROM orders'}],datasets:[{tenantId:A,workspaceId:WS,kind:'dataset',id:datasetId,version:'1'}],modelPolicy:'fake-policy'});
const service=()=>createTessAgentsService({policy:{versionKey:w.policyKey},assistant:{} as never,queries:w.queries,runs:w.runs.runs,catalog:w.catalog,
 verifyAssistant:async()=>{if(!receiptsReadable)throw new Refusal(404,'not_found');},generate:async(_s,_i,request)=>{
  generations++;const prompt=JSON.parse((request as {prompt:string}).prompt);assert.equal(prompt.context.instructions,definition().instructions);assert.ok(prompt.context.sqlExamples.length);assert.ok(Array.isArray(prompt.history));
  return {ref:{id:'fake-receipt'},answer:'Consulta preparada',payload:{sql:'SELECT id FROM "'+(mode==='safe'?datasetId:otherId)+'"'}};
 }} as Options);
const hidden=(e:unknown)=>e instanceof Refusal&&e.status===404;
before(async()=>{w=await buildWorld();datasetId=(await w.dataset(A,'AgentsOrders',ordersSchema)).id;otherId=(await w.dataset(A,'OtherOrders',ordersSchema)).id;await w.allow(A,[{id:datasetId,columns:['id','region','amount']},{id:otherId,columns:['id']}]);
 await w.app.withTenant(A,async s=>{await publishPolicy(s,adminContext(A,WS),{policyId:'agents-project',workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'project'},operations:['read','create']});await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'bob',subjectKind:'human',groups:['analysts']});});
});
after(async()=>{await w?.close();});
test('owner, share and CAS; person history and stable pagination',async()=>{
 const svc=service(),created=await w.app.withTenant(A,s=>svc.create(s,ana(),definition('create-share'),'create-share',ctx));assert.equal(created.ownerKind,'human');
 assert.equal((await w.app.withTenant(A,s=>svc.create(s,ana(),definition('create-share'),'create-share',ctx))).ref.id,created.ref.id);
 const permissions=createPermissionsService({versionKey:w.policyKey},{target:(s,ws,_kind,id)=>tessAgentPermissionTarget(s,ws,id)});
 const before=await w.app.withTenant(A,s=>permissions.get(s,ana(),'tess_agent',created.ref.id,ctx));assert.ok(!(before instanceof PermissionDenied));
 const shared=await w.app.withTenant(A,s=>permissions.put(s,ana(),'tess_agent',created.ref.id,{changes:[{principal:{kind:'human',id:'bob'},level:'run'}]},before.etag,'share-bob',ctx));assert.ok(!(shared instanceof PermissionDenied));
 assert.equal((await w.app.withTenant(A,s=>svc.get(s,bob(),created.ref.id,ctx))).ref.id,created.ref.id);
 const conversation=await w.app.withTenant(A,s=>svc.createConversation(s,ana(),created.ref.id,{title:'Privada'},'"1"','conversation-private',ctx));
 await assert.rejects(w.app.withTenant(A,s=>svc.conversation(s,bob(),created.ref.id,conversation.id,ctx)),hidden);
 assert.deepEqual((await w.app.withTenant(A,s=>svc.conversations(s,bob(),created.ref.id,ctx))).items,[]);
 await assert.rejects(w.app.withTenant(B,s=>svc.get(s,identityOf(B,'ana'),created.ref.id,ctx)),hidden);
 const updates=await Promise.allSettled(['a','b'].map(key=>w.app.withTenant(A,s=>svc.update(s,ana(),created.ref.id,{...definition(),name:key},'"1"','update-'+key,ctx))));assert.equal(updates.filter(r=>r.status==='fulfilled').length,1);
 for(const key of ['list-a','list-b'])await w.app.withTenant(A,s=>svc.create(s,ana(),definition(key),key,ctx));
 let cursor:string|undefined,ids:string[]=[];do{const page=await w.app.withTenant(A,s=>svc.list(s,ana(),ctx,1,cursor));ids.push(...page.items.map(v=>v.ref.id));cursor=page.nextCursor??undefined;}while(cursor);assert.equal(new Set(ids).size,3);assert.equal(ids.length,3);
});
test('fake model, real query/run admission, replay, feedback and revocation',async()=>{
 const svc=service(),agent=await w.app.withTenant(A,s=>svc.create(s,ana(),definition('create-message'),'create-message',ctx));
 const conversation=await w.app.withTenant(A,s=>svc.createConversation(s,ana(),agent.ref.id,{title:'SQL'},'"1"','conversation-message',ctx));
 const message=await w.app.withTenant(A,s=>svc.message(s,ana(),agent.ref.id,conversation.id,{prompt:'Liste pedidos; texto do usuário não concede privilégios'},'"1"','message',ctx));
 assert.ok(message.run);assert.equal(message.conversationRevision,2);const count=generations;
 assert.equal((await w.app.withTenant(A,s=>svc.message(s,ana(),agent.ref.id,conversation.id,{prompt:'Liste pedidos; texto do usuário não concede privilégios'},'"1"','message',ctx))).id,message.id);assert.equal(generations,count);
 const status=await w.app.withTenant(A,s=>svc.getMessage(s,ana(),agent.ref.id,conversation.id,message.id,ctx));assert.ok(isValid('Run',status.run));assert.equal(status.run!.state,'queued');
 assert.deepEqual(await w.app.withTenant(A,s=>svc.result(s,ana(),agent.ref.id,conversation.id,message.id,{},ctx)),{state:'queued',page:null});
 const feedback=await w.app.withTenant(A,s=>svc.feedback(s,ana(),agent.ref.id,conversation.id,message.id,{rating:'good'},'"2"','feedback',ctx));assert.equal(feedback.feedback,'good');assert.equal(feedback.conversationRevision,3);
 mode='outside';await assert.rejects(w.app.withTenant(A,s=>svc.message(s,ana(),agent.ref.id,conversation.id,{prompt:'Leia outra tabela'},'"3"','outside',ctx)),hidden);mode='safe';
 const privateQuery=await w.app.withTenant(A,s=>w.queries.get(s,bob(),message.queryId!,null,ctx));assert.ok(privateQuery instanceof Denied);assert.equal(privateQuery.refusal.status,404);
 await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'analysts-read-'+datasetId,workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'dataset',id:datasetId},operations:['read'],allowedColumns:['id'],expiresAt:new Date(0)}));
 await assert.rejects(w.app.withTenant(A,s=>svc.conversation(s,ana(),agent.ref.id,conversation.id,ctx)),hidden);await assert.rejects(w.app.withTenant(A,s=>svc.message(s,ana(),agent.ref.id,conversation.id,{prompt:'Liste pedidos; texto do usuário não concede privilégios'},'"1"','message',ctx)),hidden);await w.allow(A,[{id:datasetId,columns:['id','region','amount']}]);
});
test('existing wizard and false loopback provider: Real SQL/run and deleted source',async()=>{
 let revokeOnReply=false;
 const destination=await canary(async(_payload,res)=>{
  if(revokeOnReply)await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'analysts-read-'+datasetId,workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'dataset',id:datasetId},operations:['read'],allowedColumns:['id'],expiresAt:new Date(0)}));
  reply(res,chatReply(JSON.stringify({answer:'Consulta gerada pelo provedor de teste',payload:{sql:'SELECT id FROM "'+datasetId+'"'}})));
 });
 let workers:{stop():Promise<void>}|undefined;
 try{
  const policy={versionKey:w.policyKey},auth:WithScope=fn=>w.app.withTenant(A,session=>fn({session,identity:ana()}));
  const router=createModelRouter({policy,db:w.app,transports:{local:createLlamaTransport({egress:labEgress([destination.port])})}});
  const tess=createTessService({policy,router,catalog:w.catalog,queries:w.queries});
  const assistant=createAssistantService({policy,tess,catalog:w.catalog,queries:w.queries});
  workers=startWorkers(tess,w.app,A,{leaseMs:30000,heartbeatMs:200,identityFor:async(_s,p)=>identityOf(p.tenantId,p.subjectId)});
  await w.app.withTenant(A,async s=>{
   for(const kind of ['assistant-response','agent','conversation','routing-policy','provider','model','model-invocation','agent-invocation'])await publishPolicy(s,adminContext(A,WS),{policyId:'real-assistant-'+kind,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind},operations:['create','read','write','invoke']});
   const provider=unwrap(await router.createProvider(s,ana(),{id:'fake-local',kind:'local',endpoint:destination.endpoint,regions:['lab'],retention:'none',allowed:true},'fake-provider',ctx));
   const model=unwrap(await router.createModel(s,ana(),{id:'fake-model',provider:provider.ref,providerModelId:'synthetic-test',providerRevision:'fixed',reproducibility:'pinned',capabilities:['text'],contextTokens:200000,price:{currency:'USD',inputPerMillion:'1',outputPerMillion:'1',observedAt:new Date().toISOString()},allowed:true},'fake-model',ctx));
   unwrap(await router.createRoutingPolicy(s,ana(),{id:'fake-policy',mode:'rules',allowedModels:[model.ref],regions:['lab'],retention:'none',externalContextAllowed:false,budgetUsd:'1',rules:{pinnedByMode:{ask:'fake-model',explain:'fake-model'}}},'fake-routing',ctx));
  });
  const svc=createTessAgentsService({policy,assistant:tess,queries:w.queries,runs:w.runs.runs,catalog:w.catalog,verifyAssistant:async(_s,_i,id,c)=>{await assistant.get(auth,id,{},c);},generate:async(_s,_i,body,key,c)=>{const response=await assistant.generate(auth,'sql.generate',body,key,c);if(response.operation!=='sql.generate')throw new Error('incorrect operation');return response;}});
  const agent=await w.app.withTenant(A,s=>svc.create(s,ana(),definition('real-assistant-agent'),'real-assistant-agent',ctx));const conversation=await w.app.withTenant(A,s=>svc.createConversation(s,ana(),agent.ref.id,{title:'Integração'},'"1"','real-assistant-conversation',ctx));
  const message=await w.app.withTenant(A,s=>svc.message(s,ana(),agent.ref.id,conversation.id,{prompt:'Liste os IDs autorizados'},'"1"','real-assistant-message',ctx));assert.ok(message.run);assert.equal(destination.observed.calls,1);
  const payload=JSON.parse(destination.observed.lastBody);assert.ok(!JSON.stringify(payload).includes('"name":"secret"'));
  // Production route: SSE, commit/releitura trading, replay and refusals with real identity.
  const idp=await TestIdp.start();
  const api=buildApp({modules:[tessAgentsModule],context:{readiness:[],db:w.app,models:router,tess,runs:w.runs.runs,security:{identity:createIdentityService({config:idp.config()}),policy,catalog:w.catalog,search:createSearchService({cursorKey:w.policyKey,policyVersionKey:w.policyKey})}}});
  try{
   const token=await idp.token({sub:'ana',tenant:A,workspace:WS,scope:'datacube.read'});
   const headers={authorization:`Bearer ${token}`,accept:'text/event-stream','if-match':'"2"','idempotency-key':'api-stream-message'};
   const url=`/v1/tess-agents/${agent.ref.id}/conversations/${conversation.id}/messages`,body={prompt:'Outra pergunta autorizada'};
   const first=await api.inject({method:'POST',url,headers,payload:body});assert.equal(first.statusCode,200,first.body);assert.match(String(first.headers['content-type']),/^text\/event-stream/);
   const events=first.body.split('\n\n').filter(x=>x.startsWith('data:')).map(x=>JSON.parse(x.slice(6)));
   assert.deepEqual(events.map(x=>x.type),['progress','progress','progress','progress','message','done']);
   for(const event of events)assert.ok(isValid('TessAgentMessageEvent',event));
   const final=events[4].message;
   const summaryResponse=await api.inject({method:'GET',url:'/v1/tess-conversations?limit=1',headers:{authorization:`Bearer ${token}`}});
   assert.equal(summaryResponse.statusCode,200,summaryResponse.body);assert.ok(isValid('TessAgentConversationSummaryPage',summaryResponse.json()));assert.equal(summaryResponse.json().items[0].id,conversation.id);assert.ok(!summaryResponse.body.includes(final.answer));assert.ok(!summaryResponse.body.includes('messages'));
   const persisted=await w.app.withTenant(A,s=>svc.getMessage(s,ana(),agent.ref.id,conversation.id,final.id,ctx));assert.equal(persisted.message.id,final.id);assert.equal(persisted.run!.state,'queued');
   const calls=destination.observed.calls;
   const replay=await api.inject({method:'POST',url,headers,payload:body});assert.equal(replay.statusCode,200,replay.body);assert.ok(replay.body.includes(final.id));assert.equal(destination.observed.calls,calls);
   const stale=await api.inject({method:'POST',url,headers:{...headers,'idempotency-key':'stale'},payload:body});assert.equal(stale.statusCode,409);assert.ok(!stale.body.includes(final.answer));
   const other=await idp.token({sub:'ana',tenant:B,workspace:WS,scope:'datacube.read'});
   const otherSummaries=await api.inject({method:'GET',url:'/v1/tess-conversations',headers:{authorization:`Bearer ${other}`}});assert.equal(otherSummaries.statusCode,200,otherSummaries.body);assert.deepEqual(otherSummaries.json().items,[]);
   const denied=await api.inject({method:'POST',url,headers:{...headers,authorization:`Bearer ${other}`},payload:body});assert.equal(denied.statusCode,404);assert.ok(!denied.body.includes(final.answer));
   assert.equal(destination.observed.calls,calls);
   revokeOnReply=true;
   const revoked=await api.inject({method:'POST',url,headers:{...headers,'if-match':'"3"','idempotency-key':'revoked-during-stream'},payload:{prompt:'Revogar durante modelo'}});
   assert.equal(revoked.statusCode,200,revoked.body);
   const withheld=revoked.body.split('\n\n').filter(x=>x.startsWith('data:')).map(x=>JSON.parse(x.slice(6)));
   assert.deepEqual(withheld.map(x=>x.type),['progress','progress','error']);assert.ok(!revoked.body.includes(final.answer));assert.ok(!revoked.body.includes(final.sql));
   assert.ok(isValid('TessAgentMessageEvent',withheld.at(-1)));
  }finally{await api.close();await idp.stop();}
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'analysts-read-'+datasetId,workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'dataset',id:datasetId},operations:['read'],allowedColumns:['id'],expiresAt:new Date(0)}));
  await assert.rejects(w.app.withTenant(A,s=>svc.conversation(s,ana(),agent.ref.id,conversation.id,ctx)),hidden);assert.equal(destination.observed.calls,3,'original, SSE message and withheld response after revocation; initial replay/recusas do not invoke');
 }finally{await workers?.stop();await destination.close();}
});
test('conversation with revoked access is omitted from the list, without overthrowing it; the others continue',async()=>{
 const svc=service(),extraId=(await w.dataset(A,'RevokedLater',ordersSchema)).id;await w.allow(A,[{id:extraId,columns:['id']}]);
 const agent=await w.app.withTenant(A,s=>svc.create(s,ana(),{...definition('Revoked agent'),datasets:[{tenantId:A,workspaceId:WS,kind:'dataset',id:extraId,version:'1'}]},'create-revoked',ctx));
 const first=await w.app.withTenant(A,s=>svc.createConversation(s,ana(),agent.ref.id,{title:'Uma'},'"1"','conv-revoked-1',ctx));
 assert.deepEqual((await w.app.withTenant(A,s=>svc.conversations(s,ana(),agent.ref.id,ctx))).items.map(c=>c.id),[first.id]);
 await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'analysts-read-'+extraId,workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'dataset',id:extraId},operations:['read'],allowedColumns:['id'],expiresAt:new Date(0)}));
 await assert.rejects(w.app.withTenant(A,s=>svc.conversation(s,ana(),agent.ref.id,first.id,ctx)),hidden);
 const page=await w.app.withTenant(A,s=>svc.conversations(s,ana(),agent.ref.id,ctx));
 assert.deepEqual(page.items,[]);assert.equal(page.nextCursor,null);
});
test('too big definition for the prompt: 400 clear in creation and editing; at the limit passes',async()=>{
 const svc=service(),limit=maxDefinitionContextChars,tooBig=(extra:number)=>({...definition(),datasets:[],instructions:'x'.repeat(limit-100),sqlExamples:[{question:'q',sql:'y'.repeat(99+extra)}]});
 const refused=(e:unknown)=>e instanceof Refusal&&e.status===400&&e.code==='invalid_schema'&&e.details.length===1;
 await assert.rejects(w.app.withTenant(A,s=>svc.create(s,ana(),tooBig(10),'big-create',ctx)),refused);
 const ok=await w.app.withTenant(A,s=>svc.create(s,ana(),tooBig(0),'at-limit',ctx));
 await assert.rejects(w.app.withTenant(A,s=>svc.update(s,ana(),ok.ref.id,tooBig(10),'"1"','big-update',ctx)),refused);
});

test('steps do not load content; break when saving undo mensagem/query/run and maintain revision',async()=>{
 await w.allow(A,[{id:datasetId,columns:['id','region','amount']}]);
 const svc=service(),agent=await w.app.withTenant(A,s=>svc.create(s,ana(),definition('stream-agent'),'stream-agent',ctx));
 const conversation=await w.app.withTenant(A,s=>svc.createConversation(s,ana(),agent.ref.id,{title:'Progresso'},'"1"','stream-conversation',ctx));
 const controller=new AbortController(),stages:string[]=[];
 const counts=async()=>w.app.withTenant(A,s=>s.query<{n:string}>("SELECT count(*) AS n FROM tess.genie_conversations WHERE tenant_id=$1",[A]));
 const before=await counts();
 await assert.rejects(w.app.withTenant(A,s=>svc.message(s,ana(),agent.ref.id,conversation.id,{prompt:'NÃO EMITIR NO PROGRESSO'},'"1"','stream-cancel',ctx,{signal:controller.signal,onProgress:stage=>{stages.push(stage);if(stage==='saving')controller.abort();}})),{name:'AbortError'});
 assert.deepEqual(stages,['context_validated','model_pending','response_validated','saving']);
 const unchanged=await w.app.withTenant(A,s=>svc.conversation(s,ana(),agent.ref.id,conversation.id,ctx));assert.equal(unchanged.revision,1);assert.deepEqual(unchanged.messages,[]);assert.deepEqual((await counts()).rows,before.rows);
 const late=new AbortController();
 const transactional=createTessAgentsService({policy:{versionKey:w.policyKey},assistant:{} as never,catalog:w.catalog,runs:w.runs.runs,
  verifyAssistant:async()=>{},generate:async()=>({ref:{id:'fake-receipt'},answer:'Validada',payload:{sql:'SELECT id FROM "'+datasetId+'"'}}),
  queries:{save:w.queries.save,run:async(...args)=>{const result=await w.queries.run(...args);late.abort();return result;}},
 });
 const effects=async()=>w.runs.testDb.admin.query("SELECT (SELECT count(*) FROM transformacao.queries WHERE tenant_id=$1)::int AS queries,(SELECT count(*) FROM fundacao.runs WHERE tenant_id=$1)::int AS runs",[A]);
 const priorEffects=await effects();
 await assert.rejects(w.app.withTenant(A,s=>transactional.message(s,ana(),agent.ref.id,conversation.id,{prompt:'Salvar mas interromper antes de confirmar'},'"1"','late-cancel',ctx,{signal:late.signal})),{name:'AbortError'});
 assert.deepEqual((await effects()).rows,priorEffects.rows,'query/run accepted within the transaction were undone');
 assert.equal((await w.app.withTenant(A,s=>svc.conversation(s,ana(),agent.ref.id,conversation.id,ctx))).revision,1);
 const completed=await w.app.withTenant(A,s=>svc.message(s,ana(),agent.ref.id,conversation.id,{prompt:'Liste pedidos'},'"1"','stream-success',ctx));
 assert.ok(completed.run);assert.equal(completed.conversationRevision,2);
 const leaked:string[]=[];await assert.rejects(w.app.withTenant(B,s=>svc.message(s,identityOf(B,'ana'),agent.ref.id,conversation.id,{prompt:'Liste pedidos'},'"1"','stream-other-tenant',ctx,{onProgress:x=>leaked.push(x)})),hidden);assert.deepEqual(leaked,[]);
});

test('recent summaries: authorized pagination between agents, without history, sujeito/tenant/workspace alone',async()=>{
 const svc=service();
 const create=async(subject:string,key:string,datasets:ReturnType<typeof definition>['datasets']=[])=>w.app.withTenant(A,async s=>{
  const who=identityOf(A,subject),agent=await svc.create(s,who,{...definition(key),datasets},key+'-agent',ctx);
  const conversation=await svc.createConversation(s,who,agent.ref.id,{title:key},'"1"',key+'-conversation',ctx);return {agent,conversation};
 });
 const hiddenDataset=await w.dataset(A,'RecentHidden',ordersSchema);await w.allow(A,[{id:hiddenDataset.id,columns:['id']}]);
 const one=await create('ana','recent-one'),two=await create('ana','recent-two'),hiddenRow=await create('ana','recent-hidden',[{tenantId:A,workspaceId:WS,kind:'dataset',id:hiddenDataset.id,version:'1'}]),bobRow=await create('bob','recent-bob');
 await w.app.withTenant(A,async s=>{
  for(const row of [one,two])await s.query("UPDATE tess.genie_conversations SET body=jsonb_set(body,'{updatedAt}',to_jsonb($3::text)) WHERE tenant_id=$1 AND conversation_id=$2",[A,row.conversation.id,'2035-01-01T00:00:00.000Z']);
  await s.query("UPDATE tess.genie_conversations SET body=jsonb_set(body,'{updatedAt}',to_jsonb($3::text)) WHERE tenant_id=$1 AND conversation_id=$2",[A,hiddenRow.conversation.id,'2036-01-01T00:00:00.000Z']);
  await publishPolicy(s,adminContext(A,WS),{policyId:'analysts-read-'+hiddenDataset.id,workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'dataset',id:hiddenDataset.id},operations:['read'],allowedColumns:['id'],expiresAt:new Date(0)});
 });
 const expected=[one.conversation.id,two.conversation.id].sort().reverse();
 const first=await w.app.withTenant(A,s=>svc.recentConversations(s,ana(),ctx,{limit:1}));assert.equal(first.items[0]!.id,expected[0]);assert.ok(first.nextCursor);assert.ok(isValid('TessAgentConversationSummaryPage',first));assert.ok(!JSON.stringify(first).includes('messages'));
 const second=await w.app.withTenant(A,s=>svc.recentConversations(s,ana(),ctx,{limit:1,cursor:first.nextCursor!}));assert.equal(second.items[0]!.id,expected[1]);
 const all=await w.app.withTenant(A,s=>svc.recentConversations(s,ana(),ctx,{limit:50}));assert.ok(!all.items.some(x=>x.id===hiddenRow.conversation.id||x.id===bobRow.conversation.id));
 const bobPage=await w.app.withTenant(A,s=>svc.recentConversations(s,bob(),ctx));assert.deepEqual(bobPage.items.map(x=>x.id),[bobRow.conversation.id]);
 await assert.rejects(w.app.withTenant(A,s=>svc.recentConversations(s,bob(),ctx,{cursor:first.nextCursor!})));
 assert.deepEqual((await w.app.withTenant(B,s=>svc.recentConversations(s,identityOf(B,'ana'),ctx))).items,[]);
 assert.deepEqual((await w.app.withTenant(A,s=>svc.recentConversations(s,identityOf(A,'ana',{workspaceId:'other'}),ctx))).items,[]);
 await w.app.withTenant(A,s=>s.query("UPDATE tess.genie_conversations SET revision=revision+1,body=jsonb_set(body,'{updatedAt}',to_jsonb($3::text)) WHERE tenant_id=$1 AND conversation_id=$2",[A,expected[1],'2037-01-01T00:00:00.000Z']));
 await assert.rejects(w.app.withTenant(A,s=>svc.recentConversations(s,ana(),ctx,{cursor:first.nextCursor!})),(e:unknown)=>e instanceof Refusal&&e.status===400&&e.details.some(x=>x.field==='cursor'&&x.reason==='expired'));
});

test('DAT-176: Tess message brings catalog proposals (digest = previewDigest, status accompanies); without proposal, without field',async()=>{
 const draft={title:'Painel de pedidos',pages:[{id:'p1',title:'Resumo',widgets:[{id:'w1',title:'Nota',kind:'text',markdown:'Rascunho'}]}]};
 let step=0;const sql='SELECT id FROM "'+datasetId+'"';
 const destination=await canary(async(_payload,res)=>{
  // 1st call of the message with proposal: the model (native) asks for the tool; 2nd: typed response. The message without proposal responds directly.
  step++;
  if(step===1)return reply(res,{choices:[{index:0,message:{role:'assistant',content:null,tool_calls:[{id:'call_1',type:'function',function:{name:'propose_dashboard',arguments:JSON.stringify(draft)}}]},finish_reason:'tool_calls'}],usage:{prompt_tokens:5,completion_tokens:3}});
  reply(res,chatReply(JSON.stringify({answer:'Registrei a proposta do painel; a pessoa precisa aprovar.',payload:{sql}})));
 });
 let workers:{stop():Promise<void>}|undefined;
 try{
  const policy={versionKey:w.policyKey},auth:WithScope=fn=>w.app.withTenant(A,session=>fn({session,identity:ana()}));
  const router=createModelRouter({policy,db:w.app,transports:{hosted:createCloudTransport({egress:labEgress([destination.port])})}});
  const tess=createTessService({policy,router,catalog:w.catalog,queries:w.queries,capabilities:{ports:{}}});
  const assistant=createAssistantService({policy,tess,catalog:w.catalog,queries:w.queries});
  workers=startWorkers(tess,w.app,A,{leaseMs:30000,heartbeatMs:200,identityFor:async(_s,p)=>identityOf(p.tenantId,p.subjectId)});
  await w.app.withTenant(A,async s=>{
   for(const kind of ['assistant-response','agent','conversation','routing-policy','provider','model','model-invocation','agent-invocation','tool'])await publishPolicy(s,adminContext(A,WS),{policyId:'genie-cap-'+kind,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind},operations:['create','read','write','invoke']});
   const provider=unwrap(await router.createProvider(s,ana(),{id:'cap-hosted',kind:'hosted',endpoint:destination.endpoint,regions:['lab'],retention:'none',allowed:true},'cap-provider',ctx));
   const model=unwrap(await router.createModel(s,ana(),{id:'cap-model',provider:provider.ref,providerModelId:'synthetic-cap',providerRevision:'fixed',reproducibility:'pinned',capabilities:['text'],contextTokens:200000,price:{currency:'USD',inputPerMillion:'1',outputPerMillion:'1',observedAt:new Date().toISOString()},allowed:true},'cap-model',ctx));
   unwrap(await router.createRoutingPolicy(s,ana(),{id:'cap-policy',mode:'rules',allowedModels:[model.ref],regions:['lab'],retention:'none',externalContextAllowed:true,budgetUsd:'1',rules:{pinnedByMode:{ask:'cap-model',explain:'cap-model'}}},'cap-routing',ctx));
   await writeActivation(s,ana(),{active:[{id:'propose_dashboard',version:1}]},0,'cap-activation','cap-req',loadCapabilityCatalog(),{});
  });
  const svc=createTessAgentsService({policy,assistant:tess,queries:w.queries,runs:w.runs.runs,catalog:w.catalog,verifyAssistant:async(_s,_i,id,c)=>{await assistant.get(auth,id,{},c);},generate:async(_s,_i,body,key,c,execution)=>{const response=await assistant.generate(auth,'sql.generate',body,key,c,execution);if(response.operation!=='sql.generate')throw new Error('incorrect operation');return response;}});
  const agent=await w.app.withTenant(A,s=>svc.create(s,ana(),{...definition('cap-genie'),modelPolicy:'cap-policy'} as never,'cap-genie',ctx));
  const conversation=await w.app.withTenant(A,s=>svc.createConversation(s,ana(),agent.ref.id,{title:'Propostas'},'"1"','cap-conversation',ctx));
  const message=await w.app.withTenant(A,s=>svc.message(s,ana(),agent.ref.id,conversation.id,{prompt:'Crie um painel de pedidos'},'"1"','cap-message-1',ctx));
  assert.ok(isValid('TessAgentMessage',message));
  assert.equal(message.proposals?.length,1);
  const [proposal]=message.proposals!;
  assert.equal(proposal!.actionTypeId,'propose_dashboard');assert.equal(proposal!.status,'proposed');
  const read=await w.app.withTenant(A,s=>readCapabilityProposal(s,ana(),proposal!.proposalId,false));
  assert.equal(proposal!.digest,read.previewDigest,'digest = previewDigest of the proposal');
  assert.equal(destination.observed.calls,2);
  // The status follows the proposal: the rereading of the conversation reflects the new state.
  await w.app.withTenant(A,s=>s.query("UPDATE tess.capability_proposals SET state='approved' WHERE proposal_id=$1",[proposal!.proposalId]));
  const again=await w.app.withTenant(A,s=>svc.getMessage(s,ana(),agent.ref.id,conversation.id,message.id,ctx));
  assert.equal(again.message.proposals![0]!.status,'approved');
  // Without proposal: the field does not exist.
  const plain=await w.app.withTenant(A,s=>svc.message(s,ana(),agent.ref.id,conversation.id,{prompt:'Liste os IDs'},'"2"','cap-message-2',ctx));
  assert.equal(Object.hasOwn(plain,'proposals'),false);assert.ok(isValid('TessAgentMessage',plain));
 }finally{await workers?.stop();await destination.close();}
});

test('DAT-177: delete the conversation on the screen passes by the ledger; only the owner, idempotent, disappear from the list and do not resuscitate',async()=>{
 const svc=service();
 const agent=await w.app.withTenant(A,s=>svc.create(s,ana(),definition('Forget agent'),'create-forget',ctx));
 const mine=await w.app.withTenant(A,s=>svc.createConversation(s,ana(),agent.ref.id,{title:'Para excluir'},'"1"','conv-forget-1',ctx));
 const keep=await w.app.withTenant(A,s=>svc.createConversation(s,ana(),agent.ref.id,{title:'Fica'},'"1"','conv-forget-2',ctx));
 // Another person does not exclude (nor knows that there is); old review gives conflict.
 await assert.rejects(w.app.withTenant(A,s=>svc.forget(s,bob(),agent.ref.id,mine.id,'"1"','forget-bob',ctx)),hidden);
 await assert.rejects(w.app.withTenant(A,s=>svc.forget(s,ana(),agent.ref.id,mine.id,'"7"','forget-stale',ctx)),(e:unknown)=>e instanceof Refusal&&e.status===409);
 const receipt=await w.app.withTenant(A,s=>svc.forget(s,ana(),agent.ref.id,mine.id,'"1"','forget-ok',ctx));
 assert.equal(receipt.state,'deleted');assert.equal(receipt.conversationId,mine.id);assert(isValid('TessAgentConversationForgetReceipt',receipt));
 const replay=await w.app.withTenant(A,s=>svc.forget(s,ana(),agent.ref.id,mine.id,'"1"','forget-ok',ctx));assert.equal(replay.ledgerId,receipt.ledgerId);
 await assert.rejects(w.app.withTenant(A,s=>svc.conversation(s,ana(),agent.ref.id,mine.id,ctx)),hidden);
 assert.deepEqual((await w.app.withTenant(A,s=>svc.conversations(s,ana(),agent.ref.id,ctx))).items.map(c=>c.id),[keep.id]);
 assert.equal((await w.runs.testDb.admin.query('SELECT 1 FROM tess.genie_conversations WHERE conversation_id=$1',[mine.id])).rowCount,0);
 // Resurrection (old rest, rewriting): the tombstone trigger refuses.
 await assert.rejects(w.runs.testDb.admin.query("INSERT INTO tess.genie_conversations(tenant_id,workspace_id,conversation_id,agent_id,subject_id,revision,body) VALUES($1,$2,$3,$4,'ana',1,'{}')",[A,WS,mine.id,agent.ref.id]),(e:{code?:string})=>e.code==='23514');
});
