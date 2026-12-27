// DAT-48: Common person (`users` group, without any own rules) uses the global Tess only with what the installation grants.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createModelRouter,createLlamaTransport } from '@datacube/ai-router';
import type { WithScope,ModelRouter } from '@datacube/ai-router';
import { canary,chatReply,reply,labEgress } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import { unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { createTessService } from '../../src/index.ts';
import { startWorkers } from './workers.ts';
import type { Workers } from './workers.ts';
import type { TessService } from '../../src/index.ts';
import { grantUsersTess } from '../../../../installation/src/users-tess.ts';
import { A,WS,buildWorld,human,ctx,modeler } from '../../../../actions/test/pg/world.ts';
import type { World } from '../../../../actions/test/pg/world.ts';
let workers:Workers;
let w:World,tess:TessService,router:ModelRouter,destination:Canary;
const person=(id:string)=>human(id,A,['users']);
const auth=(who=person('carla')):WithScope=>fn=>w.app.withTenant(who.principal.tenantId,session=>fn({session,identity:who}),{subject:who.principal.subjectId});
const budget={cpuMillis:1000,memoryBytes:1000000,timeoutSeconds:30,inputBytes:400000,outputBytes:32000,egressHosts:['127.0.0.1'],maxCalls:8};
const refuses=(promise:Promise<unknown>,code?:string)=>assert.rejects(promise,(e:unknown)=>e instanceof Refusal&&(!code||e.code===code));
before(async()=>{
  w=await buildWorld();await w.seed(A);await w.register(A);
  destination=await canary(async(_p,res)=>reply(res,chatReply(JSON.stringify({answer:'Sem fontes',citations:[]}))));
  router=createModelRouter({policy:{versionKey:w.policyKey},db:w.app,transports:{local:createLlamaTransport({egress:labEgress([destination.port])})}});
  tess=createTessService({policy:{versionKey:w.policyKey},router,catalog:w.catalog,ontology:w.ontology,actions:w.actions,queries:createQueriesService({runs:createRunsService({policy:{versionKey:w.policyKey}}),catalog:w.catalog,policy:{versionKey:w.policyKey}})});
  workers=startWorkers(tess,w.app,A);
  // Only the model admin (modeler) configures the provider, model and routing policy; the ordinary person does not gain any rules other than the installation.
  await w.rule(A,{policyId:'modeler-models',subject:{kind:'human',id:'modeler'},resource:{kind:'model'},operations:['create','write','read','invoke']});
  for(const kind of ['provider','routing-policy'])await w.rule(A,{policyId:`modeler-${kind}`,subject:{kind:'human',id:'modeler'},resource:{kind},operations:['create','write','read','invoke']});
  await w.run(A,async s=>{
    const p=unwrap(await router.createProvider(s,modeler(),{id:'local',kind:'local',endpoint:destination.endpoint,regions:['lab'],retention:'none',allowed:true},'provider',ctx));
    const m=unwrap(await router.createModel(s,modeler(),{id:'model',provider:p.ref,providerModelId:'synthetic-test',providerRevision:'fixed',reproducibility:'pinned',capabilities:['text'],contextTokens:200000,price:{currency:'USD',inputPerMillion:'0',outputPerMillion:'0',observedAt:'2026-10-23T00:00:00Z'},allowed:true},'model',ctx));
    unwrap(await router.createRoutingPolicy(s,modeler(),{id:'default',mode:'rules',allowedModels:[m.ref],regions:['lab'],retention:'none',externalContextAllowed:false,budgetUsd:'0',rules:{pinnedByMode:{ask:'model',explain:'model',act:'model'}}},'policy',ctx));
  });
});
after(async()=>{await workers?.stop();await destination?.close();await w?.close();});
test('without the installation concession, ordinary person reads the default agent but does not open conversation',async()=>{
  const d=await tess.defaultAgent(auth(),ctx);
  await refuses(tess.createConversation(auth(),{agent:d.agent},randomUUID(),ctx));
});
test('idempotent concession creates only the minimum and does not reopen repealed rule',async()=>{
  // Previous installation: the agent already exists only with the reading rule; the upgrade adds the invocation without touching the ids.
  await w.rule(A,{policyId:'tess-default-agent-read-legado',subject:{kind:'group',id:'users'},resource:{kind:'agent',id:'legado'},operations:['read']});
  const first=await w.run(A,s=>grantUsersTess(s,WS));
  assert.ok(first.includes('tess-default-agent-invoke-legado'));first.splice(first.indexOf('tess-default-agent-invoke-legado'),1);
  assert.deepEqual(first.sort(),['installation-users-tess-agent-invocation','installation-users-tess-conversation','installation-users-tess-model','installation-users-tess-model-invocation','installation-users-tess-tool']);
  assert.deepEqual(await w.run(A,s=>grantUsersTess(s,WS)),[]);
});
test('common person creates conversation, question, list history; someone else does not see',async()=>{
  const d=await tess.defaultAgent(auth(),ctx);
  const c=await tess.createConversation(auth(),{agent:d.agent},randomUUID(),ctx);
  const r=await tess.invoke(auth(),d.agent.id,{mode:'ask',conversation:c.ref,prompt:'Olá',sources:[],budget},randomUUID(),c.revision,ctx);
  assert.ok(r);
  const got=await tess.getConversation(auth(),c.ref.id,ctx);assert.equal(got.messages.length,2);assert.equal(got.messages.at(-1)!.role,'assistant');
  assert.deepEqual((await tess.listConversations(auth(),{},ctx)).items.map(i=>i.ref.id),[c.ref.id]);
  assert.equal((await tess.listConversations(auth(person('dora')),{},ctx)).items.length,0);
  await refuses(tess.getConversation(auth(person('dora')),c.ref.id,ctx),'not_found');
  await refuses(tess.patchConversation(auth(person('dora')),c.ref.id,{pinned:true},got.revision,ctx),'not_found');
});
test('rule revoked by the administrator is not reopened by upgrade',async()=>{
  await w.rule(A,{policyId:'installation-users-tess-tool',subject:{kind:'group',id:'users'},resource:{kind:'tool'},operations:['invoke'],expiresAt:new Date(0)});
  assert.deepEqual(await w.run(A,s=>grantUsersTess(s,WS)),[]);
});
