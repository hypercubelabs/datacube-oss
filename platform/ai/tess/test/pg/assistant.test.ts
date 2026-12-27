import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createModelRouter,createLlamaTransport} from '@datacube/ai-router';
import type {ModelRouter,WithScope} from '@datacube/ai-router';
import {canary,chatReply,reply,labEgress} from '@datacube/ai-router/testing';
import type {Canary} from '@datacube/ai-router/testing';
import {unwrap,registerRowFilter} from '@datacube/catalog';
import {Refusal,isValid} from '@datacube/contracts-ts';
import type {ResourceRef,TessAssistantResponse,DashboardWidget} from '@datacube/contracts-ts';
import {createQueriesService} from '@datacube/queries';
import {createRunsService} from '@datacube/runs';
import {createIdentityService,grantMembership,revokeMembership} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {createSearchService} from '@datacube/search';
import {buildApp} from '@datacube/api';
import assistantModule from '../../../../api/src/modules/tess-assistant.ts';
import modelsModule from '../../../../api/src/modules/models.ts';
import {createAssistantService,createTessService} from '../../src/index.ts';
import type {AssistantOperation,TessService} from '../../src/index.ts';
import {startWorkers} from './workers.ts';
import type {Workers} from './workers.ts';
import {A,B,WS,buildWorld,modeler,human,ctx,readRef,str} from '../../../../actions/test/pg/world.ts';
import type {World} from '../../../../actions/test/pg/world.ts';
import { createVolumesService,volumeDescriptionContext } from '@datacube/volumes';
import type { S3Client } from '@datacube/storage';
import type { VolumeDescription } from '../../src/index.ts';

let queries:ReturnType<typeof createQueriesService>,w:World,router:ModelRouter,tess:TessService,service:ReturnType<typeof createAssistantService>,destination:Canary,dataset:ResourceRef,widget:DashboardWidget;
let clock:Date|undefined,workers:Workers,runOverride:((...args:never[])=>Promise<unknown>)|undefined;
let output:unknown,fence=false,onResponse:(()=>Promise<void>)|undefined;
const ana=()=>human('ana');
const auth=(who=ana()):WithScope=>fn=>w.app.withTenant(who.principal.tenantId,session=>fn({session,identity:who}),{subject:who.principal.subjectId});
const rule=async(columns=['deliveryId','orderId'],expired=false,rowFilterDigest:string|null=null)=>w.rule(A,{policyId:'assistant-data',subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:dataset.id},operations:['read'],allowedColumns:columns,rowFilterDigest,...(expired?{expiresAt:new Date(0)}:{})});
const input=()=>({modelPolicy:'default',maxOutputTokens:512,prompt:'Liste IDs',datasets:[dataset]});
const generate=(operation:AssistantOperation='sql.generate',body:unknown=input(),key=randomUUID(),who=ana())=>service.generate(auth(who),operation,body,key,ctx);
const refusal=(p:Promise<unknown>,status:number)=>assert.rejects(p,(e:unknown)=>e instanceof Refusal&&e.status===status);
const describeVolume:VolumeDescription=({session,identity},id,ctx)=>volumeDescriptionContext(session,identity,id,ctx,{versionKey:w.policyKey});
before(async()=>{
 w=await buildWorld();await w.seed(A);
 dataset=(await readRef(w,modeler(),'delivery:ENT-01')).sourceSnapshot.resource;
 await rule();
 for(const kind of ['catalog','schema'])await w.rule(A,{policyId:'assistant-namespace-'+kind,subject:{kind:'human',id:'ana'},resource:{kind},operations:['read']});
 await w.run(A,s=>w.catalog.ensureDefaultNamespaces(s,WS,{principal:ana().principal,requestId:ctx.requestId}));
 for(const who of ['modeler','ana'])for(const kind of ['assistant-response','agent','conversation','routing-policy','provider','model','model-invocation','query','agent-invocation'])await w.rule(A,{policyId:`assistant-${who}-${kind}`,subject:{kind:'human',id:who},resource:{kind},operations:kind==='assistant-response'?['create']:['create','read','invoke']});
 destination=await canary(async(_payload,res)=>{await onResponse?.();const text=JSON.stringify(output);reply(res,chatReply(fence?['Aqui:','```json',text,'```'].join('\n'):text,{prompt_tokens:12,completion_tokens:8,prompt_tokens_details:{cached_tokens:4}}));});
 router=createModelRouter({policy:{versionKey:w.policyKey},db:w.app,transports:{local:createLlamaTransport({egress:labEgress([destination.port])})}});
 queries=createQueriesService({runs:createRunsService({policy:{versionKey:w.policyKey}}),catalog:w.catalog,policy:{versionKey:w.policyKey}});
 tess=createTessService({now:()=>clock??new Date(),policy:{versionKey:w.policyKey},router,catalog:w.catalog,describeVolume,queries:{get:queries.get,save:queries.save,run:((...args:any[])=>runOverride?runOverride(...args as never[]):(queries.run as any)(...args)) as typeof queries.run}});
 service=createAssistantService({policy:{versionKey:w.policyKey},tess,catalog:w.catalog,describeVolume,queries});
 workers=startWorkers(tess,w.app,A,{leaseMs:30000,heartbeatMs:200});
 await w.run(A,async s=>{
  const p=unwrap(await router.createProvider(s,modeler(),{id:'local',kind:'local',endpoint:destination.endpoint,regions:['lab'],retention:'none',allowed:true},'assistant-provider',ctx));
  const m=unwrap(await router.createModel(s,modeler(),{id:'model',provider:p.ref,providerModelId:'synthetic-test',providerRevision:'fixed',reproducibility:'pinned',capabilities:['text'],contextTokens:200000,price:{currency:'USD',inputPerMillion:'1',outputPerMillion:'1',observedAt:'2026-10-23T00:00:00Z'},allowed:true},'assistant-model',ctx));
  for(const id of ['default','no-budget'])unwrap(await router.createRoutingPolicy(s,modeler(),{id,mode:'rules',allowedModels:[m.ref],regions:['lab'],retention:'none',externalContextAllowed:false,budgetUsd:id==='default'?'1':'0',rules:{pinnedByMode:{ask:'model',explain:'model'}}},id,ctx));
  const q=unwrap(await queries.save(s,modeler(),{queryId:'assistant-query',sql:'SELECT count(deliveryId) AS total FROM "'+dataset.id+'"',dialect:'duckdb',parameters:null,datasets:[dataset]},'assistant-query',ctx));
  widget={id:'deliveries',title:'Entregas',kind:'counter',query:q.ref,mapping:{value:'total'}};
 });
});
test('current version turns to current and JSON in code block is accepted',async()=>{
 output={answer:'Sugestão',payload:{sql:'SELECT deliveryId FROM deliveries'}};fence=true;
 try{const response=await generate('sql.generate',{...input(),datasets:[{...dataset,version:'current'}]});assert.equal(response.sources[0]!.resource.version,dataset.version);assert.equal((response.payload as {sql:string}).sql,'SELECT deliveryId FROM deliveries');}finally{fence=false;}
});
after(async()=>{await workers?.stop();await destination?.close();await w?.close();});
test('six operations: closed payload, SQL error, actual spec and observed use; no application of changes',async()=>{
 const cases:Array<[AssistantOperation,unknown,unknown]>=[
  ['sql.generate',input(),{sql:'SELECT deliveryId FROM deliveries'}],
  ['sql.explain',{modelPolicy:'default',maxOutputTokens:512,sql:'SELECT deliveryId FROM deliveries',datasets:[dataset]},{explanation:'Lista IDs'}],
  ['sql.fix',{modelPolicy:'default',maxOutputTokens:512,sql:'SELECT bad_column FROM deliveries',error:'coluna bad_column não existe',datasets:[dataset]},{sql:'SELECT deliveryId FROM deliveries'}],
  ['catalog.describe',{modelPolicy:'default',maxOutputTokens:512,dataset,columns:['deliveryId']},{description:'Entregas',columns:[{name:'deliveryId',description:'ID da entrega'}]}],
  ['dashboard.widget',{...input(),currentWidget:widget},{widget}],
 ];
 for(const [op,body,payload] of cases){output={answer:'Sugestão autorizada',payload};const n=destination.observed.calls;const response=await generate(op,body);assert(isValid('TessAssistantResponse',response));assert.equal(destination.observed.calls,n+1);assert.deepEqual(response.usage,{inputTokens:12,outputTokens:8,costUsd:'0.00002',costKind:'observed',cachedInputTokens:4});if(op==='sql.fix'){assert(destination.observed.lastBody.includes('bad_column'));assert(destination.observed.lastBody.includes('não existe'));}const record=await w.testDb.admin.query('SELECT agent,conversation,request FROM tess.assistant_responses WHERE response_id=$1',[response.ref.id]);assert(record.rows[0].agent);assert(record.rows[0].conversation);assert(!('sql' in record.rows[0].request));}
 output={answer:'Constante',payload:{sql:'SELECT 1'}};assert.equal((await generate('sql.generate',{...input(),datasets:[]})).sources.length,0);
 const access=unwrap(await w.run(A,s=>w.catalog.datasetAccess(s,ana(),dataset.id,ctx)));
 const sample=unwrap(await w.run(A,s=>w.catalog.storeResult(s,ana(),{run:{...dataset,kind:'run',id:'sample'},snapshot:access.snapshot,schema:{schemaVersion:'sample',columns:[{name:'deliveryId',type:'string',nullable:false}]},rows:[[str('ENT-01')],[str('ENT-02')]]},ctx)));
 output={answer:'Duas linhas na amostra',payload:{explanation:'A amostra tem ENT-01 e ENT-02'}};
 const body={modelPolicy:'default',maxOutputTokens:512,dataset,resultId:sample.resultId,prompt:'Resuma esta amostra'},key=randomUUID();
 const response=await generate('catalog.ask',body,key);assert(destination.observed.lastBody.includes('ENT-02'));assert.equal(response.sources.length,2);
 const n=destination.observed.calls;assert.deepEqual(await generate('catalog.ask',body,key),response);assert.equal(destination.observed.calls,n);
 assert.deepEqual((await service.get(auth(),response.ref.id,{limit:1},ctx)).items,[response]);
 // The public default remains strict after the internal grants.
 await refusal(w.run(A,async s=>unwrap(await w.catalog.readResult(s,ana(),sample.resultId,{limit:20},ctx))),403);
});
test('HTTP S5: five types, language, read before cost and revoked source invalid receipt',async()=>{
 const idp=await TestIdp.start(),identity=createIdentityService({config:idp.config()}),errors:unknown[]=[];
 const api=buildApp({modules:[assistantModule],context:{readiness:[],db:w.app,models:router,tess,security:{identity,policy:{versionKey:w.policyKey},search:createSearchService({cursorKey:w.policyKey,policyVersionKey:w.policyKey}),catalog:w.catalog}},onError:e=>errors.push(e)});
 for(const who of ['ana','bob'])await w.run(A,s=>grantMembership(s,{actor:modeler().principal,requestId:ctx.requestId},{workspaceId:WS,subjectId:who,subjectKind:'human',groups:[]}));
 const call=async(body:unknown,key=randomUUID(),who='ana')=>api.inject({method:'POST',url:'/v1/tess/catalog/describe',headers:{authorization:`Bearer ${await idp.token({sub:who,tenant:A,workspace:WS})}`,'idempotency-key':key},payload:body as object});
 try{
  await w.run(A,s=>w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'deliveries',datasetId:dataset.id,createdBy:'admin',now:w.clock.current}));
  await w.rule(A,{policyId:'description-create-volume',subject:{kind:'human',id:'ana'},resource:{kind:'schema',id:'workspace.default'},operations:['create_volume']});
  const volumes=createVolumesService({catalog:w.catalog,policy:{versionKey:w.policyKey},s3:{} as S3Client});
  const volume=unwrap(await w.run(A,s=>volumes.create(s,ana(),'workspace','default',{name:'description_files'},{...ctx,key:'description-volume'})));
  output={answer:'Sugestão',payload:{description:'Tabela',columns:[]}};
  const n=destination.observed.calls;
  const readOnly=await call({kind:'dataset',id:dataset.id});assert.equal(readOnly.statusCode,200,readOnly.body);
  assert.equal((await call({kind:'column',id:'workspace.default.deliveries.carrier'})).statusCode,404);
  assert.equal(destination.observed.calls,n+1);
  for(const body of [{kind:'catalog',id:'workspace'},{kind:'schema',id:'workspace.default'},{kind:'dataset',id:dataset.id,columns:['deliveryId']},{kind:'column',id:'workspace.default.deliveries.deliveryId'},{kind:'volume',id:volume.ref.id}]){
   const columns=['dataset','column'].includes(body.kind)?[{name:'deliveryId',description:'Identificador da entrega'}]:undefined;
   output={answer:'Sugestão',payload:{description:'Descrição sugerida',...(columns?{columns}:{})}};
   const request={...body,language:'pt-BR'},key=randomUUID(),before=destination.observed.calls,r=await call(request,key);
   assert.equal(r.statusCode,200,r.body);assert.equal(r.json().payload.description,'Descrição sugerida');assert.equal(destination.observed.calls,before+1);
   assert(!destination.observed.lastBody.includes('carrier'));assert(!destination.observed.lastBody.includes('ENT-01'));
   assert(destination.observed.lastBody.includes('language pt-BR'));
   assert.deepEqual((await call(request,key)).json(),r.json());assert.equal(destination.observed.calls,before+1);
  }
  const metadata=unwrap(await w.run(A,s=>w.catalog.getSchemaMetadata(s,ana(),'workspace','default',ctx)));assert.equal(metadata.description,null);assert.equal(metadata.metadataRevision,1);
  const before=destination.observed.calls;assert.equal((await call({kind:'schema',id:'workspace.default'},randomUUID(),'bob')).statusCode,404);assert.equal(destination.observed.calls,before);
  output={answer:'Sugestão',payload:{description:'Coluna',columns:[{name:'carrier',description:'Oculta'}]}};
  assert.equal((await call({kind:'column',id:'workspace.default.deliveries.deliveryId'})).statusCode,422);
  output={answer:'Sugestão',payload:{description:'Tabela',columns:[]}};
  const key=randomUUID(),body={kind:'dataset',id:dataset.id},r=await call(body,key);assert.equal(r.statusCode,200,r.body);
  await rule([],true);const calls=destination.observed.calls;
  await refusal(service.get(auth(),r.json().ref.id,{},ctx),404);assert.equal((await call(body,key)).statusCode,404);assert.equal(destination.observed.calls,calls);
  await rule();
  const namespace=await call({kind:'schema',id:'workspace.default'});assert.equal(namespace.statusCode,200,namespace.body);
  await w.rule(A,{policyId:'assistant-namespace-schema',subject:{kind:'human',id:'ana'},resource:{kind:'schema'},operations:['read','write']});
  unwrap(await w.run(A,s=>w.catalog.updateSchemaMetadata(s,ana(),'workspace','default',{description:'Comentário aceito pelo usuário'},1,'describe-metadata-change',ctx)));
  await refusal(service.get(auth(),namespace.json().ref.id,{},ctx),404);
  assert.deepEqual(errors,[]);
 }finally{await rule();await w.rule(A,{policyId:'assistant-namespace-schema',subject:{kind:'human',id:'ana'},resource:{kind:'schema'},operations:['read']});await w.run(A,s=>s.query('DELETE FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3',[A,WS,dataset.id]));await api.close();await idp.stop();}
});

test('persistent receipt competes, survives new instance and blocks interruption without repeating charge',async()=>{
 output={answer:'Sugestão',payload:{sql:'SELECT deliveryId FROM deliveries'}};const key=randomUUID(),body=input(),n=destination.observed.calls;
 const responses=await Promise.allSettled([generate('sql.generate',body,key),generate('sql.generate',body,key)]);
 const completed=responses.find(r=>r.status==='fulfilled');assert(completed&&completed.status==='fulfilled');assert.equal(destination.observed.calls,n+1);
 const response=completed.value;assert.deepEqual(await generate('sql.generate',body,key),response);
 output={answer:'Explicação',payload:{explanation:'Retorna constante'}};const other=await generate('sql.explain',{modelPolicy:'default',maxOutputTokens:512,sql:'SELECT 1',datasets:[]},key);assert.notEqual(other.ref.id,response.ref.id);
 output={answer:'Sugestão',payload:{sql:'SELECT deliveryId FROM deliveries'}};
 await refusal(generate('sql.generate',{...body,prompt:'Outro pedido'},key),409);
 const fresh=createAssistantService({policy:{versionKey:w.policyKey},tess,catalog:w.catalog});assert.equal((await fresh.get(auth(),response.ref.id,{},ctx)).items[0]!.ref.id,response.ref.id);
 await w.testDb.admin.query("UPDATE tess.assistant_responses SET state='running',body=NULL,invocation_id=NULL WHERE response_id=$1",[response.ref.id]);
 await refusal(generate('sql.generate',body,key),409);assert.equal(destination.observed.calls,n+2);
 const raw=unwrap(await w.run(A,s=>router.getInvocation(s,ana(),response.modelInvocation.id,ctx)));await refusal(tess.validateModelInvocation(auth(),raw,ctx),404);
});
test('tenant, subject, revocation and hidden source: 404 in GET/replay/modelo gross, zero bytes before cost',async()=>{
 output={answer:'Sugestão',payload:{sql:'SELECT deliveryId FROM deliveries'}};const body=input(),key=randomUUID(),response=await generate('sql.generate',body,key);
 await w.rule(A,{policyId:'bob-read-any',subject:{kind:'human',id:'bob'},resource:{kind:'model-invocation'},operations:['read-any']});
 for(const who of [human('bob'),human('ana',B)])await refusal(service.get(auth(who),response.ref.id,{},ctx),404);
 const raw=unwrap(await w.run(A,s=>router.getInvocation(s,human('bob'),response.modelInvocation.id,ctx)));await refusal(tess.validateModelInvocation(auth(human('bob')),raw,ctx),404);
 const n=destination.observed.calls;await refusal(generate('sql.generate',{...body,datasets:[{...dataset,tenantId:B}]}),404);assert.equal(destination.observed.calls,n);
 await rule([],true);await refusal(service.get(auth(),response.ref.id,{},ctx),404);await refusal(generate('sql.generate',body,key),404);await refusal(tess.validateModelInvocation(auth(),raw,ctx),404);assert.equal(destination.observed.calls,n);await rule();
});
test('DAT-303: Typed operations respect the data scope and the receipt revalidates the reader',async()=>{
 const tessOnly={...ctx,tokenScopes:[{family:'tess',access:'write'}] as const};
 const dataRead={...ctx,tokenScopes:[...tessOnly.tokenScopes,{family:'dados',access:'read'}] as const};
 const key=randomUUID(),body=input(),n=destination.observed.calls;
 output={answer:'Sugestão',payload:{sql:'SELECT deliveryId FROM deliveries'}};
 await refusal(service.generate(auth(),'sql.generate',body,key,tessOnly),403);
 await refusal(service.generate(auth(),'sql.generate',{...body,execute:true},randomUUID(),dataRead),403);
 assert.equal(destination.observed.calls,n);
 const allowed=await service.generate(auth(),'sql.generate',body,key,dataRead);
 assert.equal(allowed.sources[0]!.resource.id,dataset.id);
 const accepted=await service.status(auth(),allowed.ref.id,dataRead);
 await refusal(service.get(auth(),allowed.ref.id,{},tessOnly),404);
 await refusal(tess.getInvocation(auth(),accepted.invocation.ref.id,tessOnly),404);
 await refusal(service.generate(auth(),'sql.generate',body,key,tessOnly),403);
 assert.equal(destination.observed.calls,n+1);
});
test('sample: token adulterado/outro subject and change of coluna/filtro invalidate; irrelevant grants do not',async()=>{
 const access=unwrap(await w.run(A,s=>w.catalog.datasetAccess(s,ana(),dataset.id,ctx)));
 const sample=unwrap(await w.run(A,s=>w.catalog.storeResult(s,ana(),{run:{...dataset,kind:'run',id:'sample-envelope'},snapshot:access.snapshot,schema:{schemaVersion:'sample',columns:[{name:'deliveryId',type:'string',nullable:false}]},rows:[[str('ENT-01')]]},ctx)));
 const first=unwrap(await w.run(A,s=>w.catalog.readAssistantSample(s,ana(),sample.resultId,null,ctx)));
 await w.rule(A,{policyId:'irrelevant',subject:{kind:'human',id:'ana'},resource:{kind:'conversation',id:'unrelated'},operations:['read']});
 assert.equal(unwrap(await w.run(A,s=>w.catalog.readAssistantSample(s,ana(),sample.resultId,first.authorizationToken,ctx))).page.rows.length,1);
 await refusal(w.run(A,async s=>unwrap(await w.catalog.readAssistantSample(s,ana(),sample.resultId,first.authorizationToken+'x',ctx))),404);
 await refusal(w.run(A,async s=>unwrap(await w.catalog.readAssistantSample(s,human('bob'),sample.resultId,first.authorizationToken,ctx))),404);
 await rule(['deliveryId']);await refusal(w.run(A,async s=>unwrap(await w.catalog.readAssistantSample(s,ana(),sample.resultId,first.authorizationToken,ctx))),404);await rule();
 const filter=await w.run(A,s=>registerRowFilter(s,{actor:ana().principal,requestId:'sample-filter'},{column:'deliveryId',operator:'in',values:[str('ENT-01')]}));
 await rule(['deliveryId','orderId'],false,filter.digest);await refusal(w.run(A,async s=>unwrap(await w.catalog.readAssistantSample(s,ana(),sample.resultId,first.authorizationToken,ctx))),404);await rule();
});
test('budget, invalid output and revocation during provider never return success; faulty replay does not cost',async()=>{
 const n=destination.observed.calls;output={answer:'Sugestão',payload:{sql:'SELECT deliveryId FROM deliveries'}};
 await refusal(generate('sql.generate',{...input(),modelPolicy:'no-budget'}),403);assert.equal(destination.observed.calls,n);
 output={answer:'Widget inválido',payload:{widget:{suggestion:'texto'}}};const key=randomUUID();await refusal(generate('dashboard.widget',input(),key),422);const after=destination.observed.calls;await refusal(generate('dashboard.widget',input(),key),409);assert.equal(destination.observed.calls,after);
 output={answer:'Sugestão',payload:{sql:'SELECT deliveryId FROM deliveries'}};onResponse=async()=>{onResponse=undefined;await rule([],true);};await refusal(generate(),404);onResponse=undefined;await rule();
});
test('notebook: PG/HTTP generates Python and SQL, reviles fonts, does not execute and refuses Tess off before cost',async()=>{
 const idp=await TestIdp.start(),identity=createIdentityService({config:idp.config()});
 const api=buildApp({modules:[assistantModule],context:{readiness:[],db:w.app,models:router,tess,security:{identity,policy:{versionKey:w.policyKey},search:createSearchService({cursorKey:w.policyKey,policyVersionKey:w.policyKey}),catalog:w.catalog}}});
 await w.run(A,s=>grantMembership(s,{actor:modeler().principal,requestId:'notebook-http'},{workspaceId:WS,subjectId:'ana',subjectKind:'human',groups:[]}));
 const token=await idp.token({sub:'ana',tenant:A,workspace:WS});
 const call=(body:unknown,key=randomUUID())=>api.inject({method:'POST',url:'/v1/tess/notebook/generate',headers:{authorization:`Bearer ${token}`,'idempotency-key':key},payload:body as object});
 const longCode='# código preservado\n'.repeat(400)+'display("final_da_celula")';
 const body={...input(),prompt:'Conte as entregas',language:'python',cellSource:longCode,neighbors:[{language:'python',source:'outside = 99'}]};
 try{
  const runsBefore=(await w.testDb.admin.query('SELECT count(*) FROM fundacao.runs')).rows[0];
  for(const language of ['python','sql']){
   output={answer:'Sugestão',payload:{language,code:language==='python'?longCode:'SELECT deliveryId FROM deliveries',explanation:'Célula independente'}};
   const key=randomUUID(),n=destination.observed.calls;
   const r=await call({...body,language},key);assert.equal(r.statusCode,200,r.body);assert(isValid('TessAssistantResponse',r.json()));
   assert.equal(r.json().payload.language,language);assert.equal(destination.observed.calls,n+1);
   assert(destination.observed.lastBody.includes(`The language selected in the interface is ${language}`));
   assert(destination.observed.lastBody.includes('Conte as entregas'));
   if(language==='python'){assert(destination.observed.lastBody.includes('readDataset'));assert(destination.observed.lastBody.includes(dataset.id));assert(destination.observed.lastBody.includes('outside = 99'));assert(destination.observed.lastBody.includes('final_da_celula'));assert.equal(r.json().payload.code,longCode);}
   assert.equal((await call({...body,language},key)).json().ref.id,r.json().ref.id);assert.equal(destination.observed.calls,n+1);
   assert.equal((await call({...body,language,cellSource:'display(2)'},key)).statusCode,409);
  }
  output={answer:'Outra linguagem',payload:{language:'sql',code:'SELECT 1',explanation:'Inválido para esta célula'}};
  assert.equal((await call(body)).statusCode,422);
  assert.deepEqual((await w.testDb.admin.query('SELECT count(*) FROM fundacao.runs')).rows[0],runsBefore);
  const n=destination.observed.calls;
  for(const extra of [{language:'r'},{neighbors:Array(9).fill({language:'sql',source:''})},{cellSource:'x'.repeat(16001)},{execute:true}])assert.equal((await call({...body,...extra})).statusCode,400);
  const hiddenBody={...body,datasets:[{...dataset,id:'hidden-name'}]};
  const absent=await call(hiddenBody);await rule([],true);const denied=await call(body);
  assert.equal(absent.statusCode,404);assert.equal(denied.statusCode,404);assert(!denied.body.includes(dataset.id));assert(!denied.body.includes('deliveries'));assert.equal(destination.observed.calls,n);await rule();
  await w.rule(A,{policyId:'notebook-provider-write',subject:{kind:'human',id:'modeler'},resource:{kind:'provider'},operations:['write']});
  await w.run(A,async s=>unwrap(await router.reviseProvider(s,modeler(),'local',{id:'local',kind:'local',endpoint:destination.endpoint,regions:['lab'],retention:'none',allowed:false},1,randomUUID(),ctx)));
  const off=await call(body);assert.equal(off.statusCode,403,off.body);assert.deepEqual(off.json().details,[{field:'routing',reason:'denied'}]);assert.equal(destination.observed.calls,n);
  await w.run(A,async s=>unwrap(await router.reviseProvider(s,modeler(),'local',{id:'local',kind:'local',endpoint:destination.endpoint,regions:['lab'],retention:'none',allowed:true},2,randomUUID(),ctx)));
 }finally{await api.close();await idp.stop();await rule();}
});

test('HTTP authenticate, validate corpos/limit and protect GET raw with real identity',async()=>{
 const idp=await TestIdp.start(),identity=createIdentityService({config:idp.config()}),errors:unknown[]=[];
 const api=buildApp({modules:[assistantModule,modelsModule],context:{readiness:[],db:w.app,models:router,tess,security:{identity,policy:{versionKey:w.policyKey},search:createSearchService({cursorKey:w.policyKey,policyVersionKey:w.policyKey}),catalog:w.catalog}},onError:e=>errors.push(e)});
 for(const id of ['ana','bob'])await w.run(A,s=>grantMembership(s,{actor:modeler().principal,requestId:'assistant-http'},{workspaceId:WS,subjectId:id,subjectKind:'human',groups:[]}));
 const call=async(method:'GET'|'POST',url:string,body?:unknown,who='ana')=>api.inject({method,url,headers:{authorization:`Bearer ${await idp.token({sub:who,tenant:A,workspace:WS})}`,'idempotency-key':randomUUID()},...(body===undefined?{}:{payload:body as object})});
 try{
  assert.equal((await api.inject({method:'POST',url:'/v1/tess/sql/generate',payload:input()})).statusCode,401);
  assert.equal((await call('POST','/v1/tess/sql/fix',input())).statusCode,400);
  output={answer:'Sugestão',payload:{sql:'SELECT deliveryId FROM deliveries'}};const r=await call('POST','/v1/tess/sql/generate',input());assert.equal(r.statusCode,200,r.body);const response=r.json<TessAssistantResponse>();
  assert.equal((await call('GET',`/v1/tess/assistant-responses/${response.ref.id}?limit=1`)).statusCode,200);
  assert.equal((await call('GET',`/v1/tess/assistant-responses/${response.ref.id}?cursor=fake`)).statusCode,400);
  assert.equal((await call('GET',`/v1/model-invocations/${response.modelInvocation.id}`,undefined,'bob')).statusCode,404);
  assert.equal((await call('GET',`/v1/model-invocations/${response.modelInvocation.id}`)).statusCode,200);
  await w.run(A,s=>revokeMembership(s,{actor:modeler().principal,requestId:'assistant-revoke'},{workspaceId:WS,subjectId:'ana'}));
  assert([401,403].includes((await call('GET',`/v1/tess/assistant-responses/${response.ref.id}`)).statusCode));assert.deepEqual(errors,[]);
 }finally{await api.close();await idp.stop();}
});
test('Describe your automation: route returns scope, conditions and actions; response outside format turns capability_unsupported',async()=>{
 const idp=await TestIdp.start(),identity=createIdentityService({config:idp.config()}),errors:unknown[]=[];
 const api=buildApp({modules:[assistantModule,modelsModule],context:{readiness:[],db:w.app,models:router,tess,security:{identity,policy:{versionKey:w.policyKey},search:createSearchService({cursorKey:w.policyKey,policyVersionKey:w.policyKey}),catalog:w.catalog}},onError:e=>errors.push(e)});
 await w.run(A,s=>grantMembership(s,{actor:modeler().principal,requestId:'assistant-automation'},{workspaceId:WS,subjectId:'ana',subjectKind:'human',groups:[]}));
 const call=async(body:unknown)=>api.inject({method:'POST',url:'/v1/tag-automations:describe',headers:{authorization:`Bearer ${await idp.token({sub:'ana',tenant:A,workspace:WS})}`,'idempotency-key':randomUUID()},payload:body as object});
 try{
  const draft={scope:{catalog:'workspace',schemas:null,assetType:'table'},conditions:[{type:'name',op:'contains',value:'cliente'}],actions:[{op:'add',key:'pii',value:'email'}]};
  output={answer:'Rascunho',payload:draft};
  const ok=await call({text:'Marcar tabelas com cliente no nome como pii',catalog:'workspace'});assert.equal(ok.statusCode,200,ok.body);assert.deepEqual(ok.json(),draft);
  assert.equal((await call({catalog:'workspace'})).statusCode,400);
  output={answer:'Rascunho',payload:{scope:{catalog:'workspace'}}};
  const bad=await call({text:'qualquer coisa',catalog:'workspace'});assert.equal(bad.statusCode,422);assert.equal(bad.json().code,'capability_unsupported');
  assert.deepEqual(errors,[]);
 }finally{await api.close();await idp.stop();}
});
test('migration FORCE RLS, owner without BYPASSRLS and receipt retained for seven days',async()=>{
 const r=await w.testDb.admin.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname='tess' AND c.relname='assistant_responses'");assert(r.rows[0].relrowsecurity&&r.rows[0].relforcerowsecurity);
 const role=await w.testDb.admin.query("SELECT rolcanlogin,rolbypassrls FROM pg_roles WHERE rolname='tess_owner'");assert(!role.rows[0].rolcanlogin&&!role.rows[0].rolbypassrls);
 assert.equal((await w.run(B,s=>s.query('SELECT * FROM tess.assistant_responses'))).rows.length,0);
 const ttl=await w.testDb.admin.query("SELECT bool_and(expires_at-created_at>=interval '24 hours') AS valid FROM tess.assistant_responses");assert.equal(ttl.rows[0].valid,true);
});
test('question without tables: the server chooses tables readable by name, scheme only, and permission sends',async()=>{
 await w.run(A,async s=>{
  await w.catalog.ensureDefaultNamespaces(s,ana().principal.workspaceId,{principal:ana().principal,requestId:'ns'});
  await w.catalog.registerTable(s,ana().principal.workspaceId,{catalog:'workspace',schema:'default',table:'entregas',datasetId:dataset.id,createdBy:'ana',now:new Date()});
 });
 for(const [kind,id] of [['catalog','workspace'],['schema','workspace.default']] as Array<[string,string]>)await w.rule(A,{policyId:`auto-${kind}`,subject:{kind:'human',id:'ana'},resource:{kind,id},operations:['read']});

 output={answer:'Total por entrega',payload:{sql:'SELECT count(*) FROM workspace.default.entregas'}};
 const n=destination.observed.calls,response=await generate('sql.generate',{...input(),prompt:'Quantas entregas existem?',datasets:[]});
 assert.equal(response.sources.length,1);assert.equal(response.sources[0]!.resource.id,dataset.id);
 assert(destination.observed.lastBody.includes('workspace.default.entregas'));assert(!destination.observed.lastBody.includes('ENT-01'));assert.equal(destination.observed.calls,n+1);
 assert.deepEqual((await service.get(auth(),response.ref.id,{},ctx)).items,[response]);
 // Dashboard wizard without chosen table: the context comes from the query of the current widget and the search, and the policy is equal.
 output={answer:'Widget',payload:{widget}};
 const widgetResponse=await generate('dashboard.widget',{...input(),prompt:'Mostre as entregas',datasets:[],currentWidget:widget});
 assert.equal(widgetResponse.sources.length,1);assert.equal(widgetResponse.sources[0]!.resource.id,dataset.id);
 output={answer:'Total por entrega',payload:{sql:'SELECT count(*) FROM workspace.default.entregas'}};
 // Ask: Run the internal query and return only the run reference; DDL does not run.
 // The duckdb engine does not exist in this test world: run is simulated; internal query is saved for real.
 const submitted:unknown[]=[];
 runOverride=(async(_s:unknown,_i:unknown,body:unknown)=>{submitted.push(body);return {ok:true,value:{run:{ref:{...dataset,kind:'run',id:'run-auto',version:'1'}}}};}) as never;
 const runner=service;
 const ran=await runner.generate(auth(),'sql.generate',{...input(),prompt:'Quantas entregas existem?',datasets:[],execute:true},randomUUID(),ctx);
 assert.equal((ran as {run?:{id:string}}).run?.id,'run-auto');assert.equal(submitted.length,1);
 output={answer:'Apagar',payload:{sql:'DROP TABLE workspace.default.entregas'}};
 assert.equal(((await runner.generate(auth(),'sql.generate',{...input(),prompt:'Apague entregas',datasets:[],execute:true},randomUUID(),ctx)) as {run?:unknown}).run,undefined);assert.equal(submitted.length,1);
 // Without dataset reading permission, nothing comes into context.
 await rule([],true);
 assert.equal((await generate('sql.generate',{...input(),prompt:'Quantas entregas existem?',datasets:[]})).sources.length,0);
});

// ---- DAT-175 T3: a Tess only ----
const eventsOf=async(id:string)=>(await w.testDb.admin.query("SELECT kind,payload FROM tess.invocation_events WHERE invocation_id=$1 ORDER BY seq",[id])).rows as Array<{kind:string;payload:Record<string,unknown>}>;
const receiptOf=async(responseId:string)=>(await w.testDb.admin.query("SELECT invocation_id,state FROM tess.assistant_responses WHERE response_id=$1",[responseId])).rows[0] as {invocation_id:string;state:string};
test('T3: the 8 operations pass through the core: invocation, events, on receipt and even format',async()=>{
 await rule();
 const cases:Array<[AssistantOperation,unknown,unknown]>=[
  ['sql.generate',input(),{sql:'SELECT deliveryId FROM deliveries'}],
  ['sql.explain',{modelPolicy:'default',maxOutputTokens:512,sql:'SELECT 1',datasets:[dataset]},{explanation:'Constante'}],
  ['sql.fix',{modelPolicy:'default',maxOutputTokens:512,sql:'SELECT x FROM deliveries',error:'coluna x',datasets:[dataset]},{sql:'SELECT deliveryId FROM deliveries'}],
  ['notebook.generate',{...input(),language:'sql',cellSource:'',neighbors:[]},{language:'sql',code:'SELECT 1',explanation:'ok'}],
  ['catalog.describe',{modelPolicy:'default',maxOutputTokens:512,dataset,columns:['deliveryId']},{description:'Entregas',columns:[{name:'deliveryId',description:'ID'}]}],
  ['dashboard.widget',{...input(),currentWidget:widget},{widget}],
  ['automation.describe',{modelPolicy:'default',maxOutputTokens:512,prompt:'Marcar tabelas de cliente como pii'},{scope:{catalog:'workspace',schemas:null,assetType:'table'},conditions:[{type:'name',op:'contains',value:'cliente'}],actions:[{op:'add',key:'pii',value:'email'}]}],
 ];
 const access=unwrap(await w.run(A,s=>w.catalog.datasetAccess(s,ana(),dataset.id,ctx)));
 const stored=unwrap(await w.run(A,s=>w.catalog.storeResult(s,ana(),{run:{...dataset,kind:'run',id:'sample-t3'},snapshot:access.snapshot,schema:{schemaVersion:'sample',columns:[{name:'deliveryId',type:'string',nullable:false}]},rows:[[str('ENT-01')]]},ctx)));
 cases.unshift(['catalog.ask',{modelPolicy:'default',maxOutputTokens:512,dataset,resultId:stored.resultId,prompt:'Quantas linhas?'},{explanation:'Uma linha'}]);
 for(const [operation,body,payload] of cases){
  output={answer:'Resposta do núcleo',payload};const calls=destination.observed.calls;
  const response=await generate(operation,body).catch(e=>{console.log('OPFAIL',operation,e.status);throw e;});
  assert.equal(destination.observed.calls,calls+1,operation);assert(isValid('TessAssistantResponse',response),operation);assert.equal(response.operation,operation);
  const receipt=await receiptOf(response.ref.id);assert.equal(receipt.state,'succeeded');assert(receipt.invocation_id,operation);
  const kinds=(await eventsOf(receipt.invocation_id)).map(e=>e.kind);
  for(const kind of ['queued','started','step_started','model_completed','succeeded'])assert(kinds.includes(kind),`${operation}: ${kind}`);
  const invocation=await tess.getInvocation(auth(),receipt.invocation_id,ctx);assert.equal(invocation.state,'succeeded');assert.equal(invocation.result?.typed?.operation,operation);assert.equal(invocation.result?.modelInvocations.at(-1)?.id,response.modelInvocation.id);
  assert.deepEqual((await service.get(auth(),response.ref.id,{},ctx)).items,[response]);
 }
});
test('T3: idempotence per operation, cancellation and Prefer: respond-async close receipt',async()=>{
 await rule();
 output={answer:'Sugestão',payload:{sql:'SELECT deliveryId FROM deliveries'}};
 // Idepotence: same key and same body = same answer and one invocation.
 const key=randomUUID(),first=await generate('sql.generate',input(),key),calls=destination.observed.calls;
 assert.deepEqual(await generate('sql.generate',input(),key),first);assert.equal(destination.observed.calls,calls);
 assert.equal((await w.testDb.admin.query("SELECT count(*)::int n FROM tess.agent_invocations WHERE invocation_id=$1",[(await receiptOf(first.ref.id)).invocation_id])).rows[0].n,1);
 // Cancellation of an operation: the invocation turns cancelled and the call refusal unsuccessful.
 let release:(()=>void)|undefined;const held=new Promise<void>(resolve=>{release=resolve;});
 onResponse=async()=>{onResponse=undefined;await held;};
 const cancelKey=randomUUID(),pending=generate('sql.generate',{...input(),prompt:'Será cancelada'},cancelKey).then(()=>'ok',e=>e);
 let id:string|undefined;for(let n=0;n<100&&!id;n++){await new Promise(r=>setTimeout(r,50));id=(await w.testDb.admin.query("SELECT invocation_id FROM tess.assistant_responses WHERE idempotency_key=$1",[cancelKey])).rows[0]?.invocation_id??undefined;}
 assert(id);await tess.cancelInvocation(auth(),id!,undefined,randomUUID(),ctx);release!();
 const outcome=await pending;assert(outcome instanceof Refusal);assert.equal((outcome as Refusal).status,409);
 assert.equal((await tess.getInvocation(auth(),id!,ctx)).state,'cancelled');
 // respond-async: accepts, follows the events and reads the answer; the receipt closes in reading.
 const accepted=await service.accept(auth(),'sql.generate',{...input(),prompt:'Assíncrona'},randomUUID(),ctx);
 assert(accepted.assistantResponseId);assert.equal(accepted.invocation.mode,'ask');
 for(let n=0;n<200;n++){const page=await tess.readEvents(auth(),accepted.invocation.ref.id,0,200,ctx);if(page.state==='succeeded')break;await new Promise(r=>setTimeout(r,50));}
 const page=await service.get(auth(),accepted.assistantResponseId,{},ctx);assert.equal(page.items[0]!.operation,'sql.generate');
 assert.equal((await service.status(auth(),accepted.assistantResponseId,ctx)).invocation.state,'succeeded');
});
test('T3: derivative agent with scope: dataset outside the scope is refused and the agent is reused',async()=>{
 await rule();
 output={answer:'Sugestão',payload:{sql:'SELECT deliveryId FROM deliveries'}};
 const agent={id:'genie-t3-r1',instructions:'Tess space instructions: sempre use a coluna deliveryId.',scopeDatasets:[dataset.id]};
 const first=await service.generate(auth(),'sql.generate',input(),randomUUID(),ctx,{surface:'genie',agent});
 assert(destination.observed.lastBody.includes('sempre use a coluna deliveryId'));assert(destination.observed.lastBody.includes('Surface: Tess space'));
 const second=await service.generate(auth(),'sql.generate',{...input(),prompt:'Outra'},randomUUID(),ctx,{surface:'genie',agent});
 assert.notEqual((await receiptOf(first.ref.id)).invocation_id,(await receiptOf(second.ref.id)).invocation_id);
 assert.equal((await w.testDb.admin.query("SELECT count(DISTINCT agent->>'id')::int n FROM tess.assistant_responses WHERE response_id=ANY($1)",[[first.ref.id,second.ref.id]])).rows[0].n,1);
 const calls=destination.observed.calls;
 await refusal(service.generate(auth(),'sql.generate',input(),randomUUID(),ctx,{surface:'genie',agent:{...agent,id:'genie-t3-r2',scopeDatasets:['outro-dataset']}}),404);
 assert.equal(destination.observed.calls,calls);
});
test('T3: RC1 fresh context: date, revocation between calls, edited font and selection only in new invocation',async()=>{
 await rule();
 output={answer:'Sugestão',payload:{sql:'SELECT deliveryId FROM deliveries'}};
 clock=new Date('2031-02-03T10:00:00Z');await generate();assert(destination.observed.lastBody.includes('2031-02-03'));
 clock=new Date('2031-02-04T10:00:00Z');await generate('sql.generate',{...input(),prompt:'Outro dia'});assert(destination.observed.lastBody.includes('2031-02-04'));assert(!destination.observed.lastBody.includes('2031-02-03'));clock=undefined;
 // Retreating between two calls is worth it on time.
 await generate('sql.generate',{...input(),prompt:'Antes de revogar'});await rule([],true);
 await refusal(generate('sql.generate',{...input(),prompt:'Depois de revogar'}),404);await rule();
 // Editing the font (columns allowed) between two calls changes the context of the following.
 await rule(['deliveryId']);const narrow=await generate('sql.generate',{...input(),prompt:'Coluna única'});
 assert(!destination.observed.lastBody.includes('orderId'));assert.equal(narrow.sources.length,1);await rule();
 await generate('sql.generate',{...input(),prompt:'Colunas de novo'});assert(destination.observed.lastBody.includes('orderId'));
 // The selection is only valid in new invocation: the old answer remains linked to the set of before.
 const withData=await generate('sql.generate',{...input(),prompt:'Com tabela'}),without=await generate('sql.generate',{...input(),datasets:[],prompt:'Sem tabela e sem nome parecido'});
 assert.equal(withData.sources.length,1);assert.notDeepEqual(withData.sources,without.sources);
 assert.equal((await service.get(auth(),withData.ref.id,{},ctx)).items[0]!.sources.length,1);
});
