import {buildWorld,A,WS,human,ctx} from '../../../catalog/test/pg/world.ts';
import {ensureWorkspaceHome,unwrap} from '@datacube/catalog';
import {grantMembership,createIdentityService} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {createModelRouter,createLlamaTransport,createCloudTransport,sameRef,estimateInputTokens} from '@datacube/ai-router';
import {canary,chatReply,reply,labEgress} from '../../../ai/router/src/testing.ts';
import {createDocumentAgentsService,documentAgentInstructions} from '../../src/index.ts';
import {createSearchService} from '@datacube/search';
import {searchRevalidators} from '../../../api/src/search-revalidators.ts';
import {buildApp} from '../../../api/src/app.ts';
import nativeModule from '../../../api/src/modules/document-agents.ts';
export async function documentWorld(fullApp=false){
 const w=await buildWorld(),idp=await TestIdp.start(),control={answer:'{"label":"safe"}',delay:0,onCall:null as null|(()=>Promise<void>)},server=await canary(async(_p,res)=>{await control.onCall?.();if(control.delay)await new Promise(r=>setTimeout(r,control.delay));reply(res,chatReply(control.answer,{prompt_tokens:12,completion_tokens:8}));}),policy={versionKey:w.policyKey},modelRef={tenantId:A,workspaceId:WS,kind:'model',id:'json-model',version:'v1'},admin=human('admin',A,['admins']),ana=human('ana');
 const egress=labEgress([server.port]),router=createModelRouter({db:w.app,policy,transports:{local:createLlamaTransport({egress}),hosted:createCloudTransport({egress})},attemptTimeoutMs:3000});
 for(const kind of ['provider','model','routing-policy'])await w.rule(A,{policyId:'admin-'+kind,subject:{kind:'group',id:'admins'},resource:{kind},operations:['create','write','read']});
 for(const kind of ['model','routing-policy'])await w.rule(A,{policyId:'ana-'+kind,subject:{kind:'human',id:'ana'},resource:{kind},operations:kind==='model'?['read','invoke']:['read']});
 await w.rule(A,{policyId:'ana-invocations',subject:{kind:'human',id:'ana'},resource:{kind:'model-invocation'},operations:['read']});
 await w.run(A,async s=>{for(const sub of ['ana','bob'])await grantMembership(s,{actor:human('system-installer').principal,requestId:'member'},{workspaceId:WS,subjectId:sub,subjectKind:'human',groups:[]});await ensureWorkspaceHome(s,WS,{subjectId:'ana',email:'ana@example.invalid'},{principal:ana.principal,requestId:'home'});await w.catalog.ensureDefaultNamespaces(s,WS,{principal:admin.principal,requestId:'namespace'});
  const p=unwrap(await router.createProvider(s,admin,{id:'json-local',kind:'local',endpoint:server.endpoint,regions:['eu'],retention:'none',allowed:true},'provider',ctx));unwrap(await router.createModel(s,admin,{id:modelRef.id,provider:p.ref,providerModelId:'example-json',providerRevision:'1',reproducibility:'pinned',capabilities:['text'],contextTokens:100000,price:{currency:'USD',inputPerMillion:'0',outputPerMillion:'0',observedAt:'2026-11-01T12:00:00Z'},allowed:true},'model',ctx));unwrap(await router.createRoutingPolicy(s,admin,{id:'serving',mode:'rules',allowedModels:[modelRef],regions:['eu'],retention:'none',externalContextAllowed:false,budgetUsd:'1',rules:{pinnedByMode:{ask:modelRef.id}}},'policy',ctx));});
 const dataset=await w.asset(A,'dataset','Example document text'),table={catalog:'workspace',schema:'default',table:'example_documents'};await w.commit(A,dataset.ref.id,{expected:null,next:'document-snapshot'});await w.run(A,s=>w.catalog.registerTable(s,WS,{...table,datasetId:dataset.ref.id,createdBy:'admin',now:w.clock.current}));
 const grant=async(columns=['region'],expired=false)=>w.rule(A,{policyId:'ana-source',subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:dataset.ref.id},operations:['read'],allowedColumns:columns,...(expired?{expiresAt:new Date(0)}:{})});await grant();for(const [kind,id,operations] of [['catalog','workspace',['read','use_catalog']],['schema','workspace.default',['read','use_schema']]] as const)await w.rule(A,{policyId:'source-'+kind,subject:{kind:'human',id:'ana'},resource:{kind,id},operations:[...operations]});
 const search=createSearchService({cursorKey:w.cursorKey,policyVersionKey:w.policyKey,revalidate:searchRevalidators(w.catalog,undefined as never,w.policyKey)});
 const api=buildApp({context:{db:w.app,readiness:[],models:router,security:{catalog:w.catalog,search,policy,identity:createIdentityService({config:idp.config()})}},...(fullApp?{}:{modules:[nativeModule]})});
 const token=await idp.token({sub:'ana',tenant:A,workspace:WS,scope:'datacube.read datacube.write',expiresIn:7200}),headers={authorization:'Bearer '+token};
 const service=createDocumentAgentsService({catalog:w.catalog,policy,cursorKey:w.cursorKey,validateModel:async(session,identity,v,c)=>(await router.documentRequests(v.ref,v.source.classification).playgroundModels(fn=>fn({session,identity}),c,{model:v.spec.model.id,policy:v.spec.policy})).items.some(m=>sameRef(m.model,v.spec.model)&&m.policy===v.spec.policy&&v.spec.maxOutputTokens<=m.maxOutputTokens&&v.spec.maxOutputTokens+estimateInputTokens([{role:'system',content:documentAgentInstructions(v.spec)},{role:'user',content:'x'}])<=m.contextTokens)});
 async function post(url:string,payload:object,key:string=crypto.randomUUID(),revision?:number){return api.inject({method:'POST',url,headers:{...headers,'idempotency-key':key,...(revision?{'if-match':'"'+revision+'"'}:{})},payload});}
 return {w,api,idp,server,control,router,modelRef,table,dataset,grant,ana,headers,post,service,async close(){await api.close();await idp.stop();await server.close();await w.close();}};
}
