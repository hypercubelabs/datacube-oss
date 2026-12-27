import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createIdentityService,grantMembership} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {createCredential} from '../../../apps/src/credentials.ts';
import {createJobScanner} from '../../../jobs/src/scheduler.ts';
import {buildApp} from '../../../api/src/app.ts';
import modelsModule from '../../../api/src/modules/registered-models.ts';
import {buildWorld,A,B,WS,human,ctx,refusalOf} from '../../../catalog/test/pg/world.ts';
import {Denied,unwrap} from '@datacube/catalog';
import {isValid,Refusal} from '@datacube/contracts-ts';
import {registerArtifact,contentDigest} from '@datacube/runs';
import {manifestFor,refOf} from '../../../runs/src/testing.ts';
import {createRegisteredModelsService} from '../../src/index.ts';
import {expireModelTraces} from '../../src/model-traces.ts';
import {readableModelSource} from '../../src/model-source.ts';

test('Models: identity, RLS, CAS, receipt and exact source with equal bytes',async()=>{
 const w=await buildWorld();try{
  let starts=0,allowed=false;
  const admin=human('admin',A,['admins']),ana=human('ana'),bob=human('bob'),ml=createRegisteredModelsService({catalog:w.catalog,policy:{versionKey:w.policyKey},cursorKey:w.cursorKey},{
   read:async()=>({id:'deploy',name:'Deploy'}),
   canConfigure:async(_s,i,id)=>i.principal.subjectId==='ana'&&id==='deploy',
   start:async(_s,_i,id,_model,version)=>{assert.equal(id,'deploy');assert.equal(version,2);if(!allowed)throw new Refusal(404,'not_found');starts++;return 'run-two';},
   run:async(_s,_i,jobId,runId)=>({jobId,runId,state:'queued'}),
  });
  // DAT-248 (E6-23): only the Catalog record. Each person writes in schema itself; the model inherits the schema access.
  for(const kind of ['catalog','schema'])await w.rule(A,{policyId:'admin-'+kind,subject:{kind:'group',id:'admins'},resource:{kind},operations:['create','read','write','delete','use_catalog','use_schema','create_schema']});
  await w.run(A,async s=>{unwrap(await w.catalog.createCatalog(s,admin,{name:'lab'},'catalog',ctx));for(const name of ['ml','bob'])unwrap(await w.catalog.createSchema(s,admin,'lab',{name},'schema-'+name,ctx));});
  for(const [who,schema] of [['ana','ml'],['bob','bob']] as const){await w.rule(A,{policyId:who+'-catalog',subject:{kind:'human',id:who},resource:{kind:'catalog',id:'lab'},operations:['use_catalog']});await w.rule(A,{policyId:who+'-schema',subject:{kind:'human',id:who},resource:{kind:'schema',id:'lab.'+schema},operations:['read','write','execute','use_schema']});}
  assert.equal((await refusalOf(w.run(A,s=>ml.create(s,ana,{registry:'workspace',name:'humidity'} as never,'old-registry',ctx)))).status,400);
  const model=await w.run(A,async s=>unwrap(await ml.create(s,ana,{registry:'catalog',name:'lab.ml.humidity'},'create-one',ctx)));
  const again=await w.run(A,async s=>unwrap(await ml.create(s,ana,{registry:'catalog',name:'lab.ml.humidity'},'create-one',ctx)));assert.equal(again.ref.id,model.ref.id);
  assert.ok(await w.run(A,s=>ml.get(s,bob,model.ref.id,ctx)) instanceof Denied);
  assert.ok(await w.run(B,s=>ml.get(s,human('ana',B),model.ref.id,ctx)) instanceof Denied);
  assert.ok(await w.run(A,s=>ml.get(s,{...ana,principal:{...ana.principal,workspaceId:'other'}},model.ref.id,ctx)) instanceof Denied);
  assert.equal((await w.run(B,s=>s.query('SELECT * FROM tess.registered_models'))).rowCount,0);
  const source=await w.asset(A,'pipeline','source');
  await w.rule(A,{policyId:'ana-source',subject:{kind:'human',id:'ana'},resource:{kind:'pipeline',id:source.ref.id},operations:['read']});
  const bytes=JSON.stringify({format:'datacube-portable-model-v1',link:'linear',features:['temperature','pressure'],coefficients:[2,-1],intercept:1}),hash=contentDigest(bytes),artifact=refOf(A,WS,'model',source.ref.id,'1');
  await w.run(A,s=>registerArtifact(s,{actor:admin.principal,requestId:'artifact'}, {manifest:manifestFor(artifact,'model',hash),content:bytes}));
  const v=await w.run(A,async s=>unwrap(await w.catalog.createVersion(s,admin,source.ref.id,{branch:'main',parent:null,manifestDigest:hash,publish:true},source.revision,'publish-source',ctx)));
  const input={source:v.ref,artifact};
  // The two numbers are independent; the association is explicit and not inferred from digest.
  const artifact2={...artifact,version:'2'};
  await w.run(A,s=>registerArtifact(s,{actor:admin.principal,requestId:'artifact-2'},{manifest:manifestFor(artifact2,'model',hash),content:bytes}));
  assert.equal((await w.run(A,s=>readableModelSource(w.catalog,s,ana,v.ref,artifact2,ctx)))?.artifact.version,'2');
  const other=await w.asset(A,'pipeline','same-bytes-other-id'),otherArtifact={...artifact,id:other.ref.id};
  await w.run(A,s=>registerArtifact(s,{actor:admin.principal,requestId:'other-artifact'},{manifest:manifestFor(otherArtifact,'model',hash),content:bytes}));
  assert.equal(await w.run(A,s=>readableModelSource(w.catalog,s,ana,v.ref,otherArtifact,ctx)),null);
  assert.equal(await w.run(A,s=>readableModelSource(w.catalog,s,ana,v.ref,{...artifact,workspaceId:'other'},ctx)),null);
  const wrongBytes={...artifact,version:'3'},wrongHash=contentDigest('different model bytes');
  await w.run(A,s=>registerArtifact(s,{actor:admin.principal,requestId:'different-artifact'},{manifest:manifestFor(wrongBytes,'model',wrongHash),content:'different model bytes'}));
  assert.equal(await w.run(A,s=>readableModelSource(w.catalog,s,ana,v.ref,wrongBytes,ctx)),null);
  const registered=await w.run(A,async s=>unwrap(await ml.registerVersion(s,ana,model.ref.id,input,1,'version-one',ctx)));assert.equal(registered.state,'registered');assert.equal(registered.artifact?.id,source.ref.id);
  assert.equal((await w.run(A,async s=>unwrap(await ml.registerVersion(s,ana,model.ref.id,input,1,'version-one',ctx)))).number,1);
  const bad={...input,artifact:{...artifact,id:'same-bytes-other-id'}};
  assert.ok(await w.run(A,s=>ml.registerVersion(s,ana,model.ref.id,bad,2,'wrong-source',ctx)) instanceof Denied);
  assert.equal((await refusalOf(w.run(A,s=>ml.command(s,ana,model.ref.id,{op:'update',description:'stale'},1,'stale',ctx)))).status,409);
  const aliased=await w.run(A,async s=>unwrap(await ml.command(s,ana,model.ref.id,{op:'alias',name:'Champion',version:1},2,'alias',ctx)));assert.equal(aliased.aliases[0]?.version,1);
  const trashed=await w.run(A,async s=>unwrap(await ml.command(s,ana,model.ref.id,{op:'trash'},3,'trash',ctx)));assert.ok(trashed.deletedAt);
  assert.equal((await w.run(A,async s=>unwrap(await ml.command(s,ana,model.ref.id,{op:'trash'},3,'trash',ctx)))).revision,4);
  assert.equal((await w.run(A,async s=>unwrap(await ml.command(s,ana,model.ref.id,{op:'restore'},4,'restore',ctx)))).revision,5);
  assert.equal((await w.run(A,async s=>unwrap(await ml.command(s,ana,model.ref.id,{op:'restore'},4,'restore',ctx)))).revision,5);
  // DAT-248 (MLX-11): Add version tags; Repeated key and the certification tag (of the model) are rejected; nonexistent version goes as 404.
  assert.equal((await w.run(A,async s=>unwrap(await ml.command(s,ana,model.ref.id,{op:'versionTags',version:1,tags:[{key:'stage',value:'test'}]},5,'version-tags',ctx)))).revision,6);
  assert.deepEqual((await w.run(A,async s=>unwrap(await ml.version(s,ana,model.ref.id,1,ctx)))).tags,[{key:'stage',value:'test'}]);
  assert.deepEqual((await w.run(A,async s=>unwrap(await ml.get(s,ana,model.ref.id,ctx)))).versions[0]?.tags,[{key:'stage',value:'test'}]);
  for(const tags of [[{key:'a',value:'1'},{key:'A',value:'2'}],[{key:'system.certification_status',value:'certified'}]])assert.equal((await refusalOf(w.run(A,s=>ml.command(s,ana,model.ref.id,{op:'versionTags',version:1,tags},6,'bad-tags-'+tags.length,ctx)))).status,400);
  assert.ok(await w.run(A,s=>ml.command(s,ana,model.ref.id,{op:'versionTags',version:9,tags:[]},6,'no-version',ctx)) instanceof Denied);
  assert.ok(await w.run(A,s=>ml.command(s,bob,model.ref.id,{op:'versionTags',version:1,tags:[]},6,'bob-tags',ctx)) instanceof Denied);
  const configure=(jobId:string|null,revision:number,key:string)=>w.run(A,async s=>unwrap(await ml.command(s,ana,model.ref.id,{op:'deploymentJob',jobId},revision,key,ctx)));
  assert.equal((await refusalOf(configure('private-job',6,'connect-private'))).status,404);
  await configure('deploy',6,'connect');
  assert.equal((await w.run(A,async s=>unwrap(await ml.get(s,ana,model.ref.id,ctx)))).deploymentJob?.id,'deploy');
  await w.rule(A,{policyId:'bob-model-editor',subject:{kind:'human',id:'bob'},resource:{kind:'schema',id:'lab.ml'},operations:['read','write','use_schema']});
  const editable=await w.run(A,async s=>unwrap(await ml.get(s,bob,model.ref.id,ctx)));
  assert.equal(editable.model.canEdit,true);
  assert.equal(editable.canConfigureDeployment,false);
  assert.equal(editable.canChangeOwner,false);
  assert.equal((await w.run(A,async s=>unwrap(await ml.get(s,ana,model.ref.id,ctx)))).canChangeOwner,true);
  assert.ok(await w.run(A,s=>ml.command(s,bob,model.ref.id,{op:'deploymentJob',jobId:null},7,'bob-disconnect',ctx)) instanceof Denied);
  const register=()=>w.run(A,async s=>unwrap(await ml.registerVersion(s,ana,model.ref.id,input,7,'version-two',ctx)));
  assert.equal((await refusalOf(register())).status,404);
  assert.equal((await w.run(A,async s=>unwrap(await ml.get(s,ana,model.ref.id,ctx)))).model.versionCount,1);
  allowed=true;
  assert.deepEqual((await register()).deploymentRun,{jobId:'deploy',runId:'run-two',state:'queued'});
  assert.equal((await register()).number,2);
  assert.equal(starts,1);
  await configure(null,8,'disconnect');
  assert.equal((await w.run(A,async s=>unwrap(await ml.get(s,ana,model.ref.id,ctx)))).deploymentJob,null);
  const serve=(enabled:boolean,expected:number,key:string)=>w.run(A,async s=>unwrap(await ml.command(s,ana,model.ref.id,{op:'serveVersion',version:2,enabled},expected,key,ctx)));
  await serve(true,9,'enable-serving');
  const version=await w.run(A,async s=>unwrap(await ml.version(s,ana,model.ref.id,2,ctx)));
  assert.equal(version.serving?.enabled,true);
  // DAT-248 (MLX-11): without signature on the call, it exits from the registered declarative artifact (input variables and output prediction).
  assert.deepEqual(version.signature?.inputs.columns.map(c=>c.name),['temperature','pressure']);
  assert.deepEqual(version.signature?.outputs.columns,[{name:'prediction',type:'double',nullable:false}]);
  assert.equal((await w.run(A,async s=>unwrap(await ml.get(s,ana,model.ref.id,ctx)))).versions[0]?.servingEnabled,true);
  const endpointId=version.serving!.endpoint!.id;
  const endpoint=await w.run(A,async s=>unwrap(await ml.servingEndpoint(s,ana,endpointId,ctx)));
  assert.ok(isValid('ModelEndpoint',endpoint));assert.equal(endpoint.state,'ready');
  assert.ok(await w.run(B,s=>ml.servingEndpoint(s,human('ana',B),endpointId,ctx)) instanceof Denied);
  assert.ok(await w.run(A,s=>ml.invokeServing(s,bob,endpointId,{instances:[[3,1]]},1,'bob-prediction',ctx)) instanceof Denied);
  const invoke=(instances:number[][],revision:number,key:string)=>w.run(A,async s=>unwrap(await ml.invokeServing(s,ana,endpointId,{instances},revision,key,ctx)));
  assert.deepEqual((await invoke([[3,1],[1,3]],1,'predict')).predictions,[6,0]);
  assert.deepEqual((await invoke([[3,1],[1,3]],1,'predict')).predictions,[6,0]);
  assert.equal((await refusalOf(invoke([[2,1]],1,'predict'))).status,409);
  assert.equal((await refusalOf(invoke([[2]],1,'predict-invalid'))).status,400);
  await serve(false,10,'stop-serving');
  assert.equal((await refusalOf(invoke([[3,1]],1,'predict-stopped'))).status,404);
  await serve(true,11,'restart-serving');
  assert.equal((await refusalOf(invoke([[3,1]],1,'predict-stale'))).status,409);
  assert.deepEqual((await invoke([[3,1]],3,'predict-new')).predictions,[6]);
  await w.rule(A,{policyId:'ana-source',subject:{kind:'human',id:'ana'},resource:{kind:'pipeline',id:source.ref.id},operations:['read'],expiresAt:new Date(0)});
  assert.equal((await refusalOf(invoke([[3,1]],3,'predict-revoked'))).status,404);
  const hidden=await w.run(A,async s=>unwrap(await ml.version(s,ana,model.ref.id,1,ctx)));assert.equal(hidden.state,'unavailable');assert.equal(hidden.artifact,null);assert.equal(hidden.signature,null);
  assert.ok(await w.run(A,s=>ml.registerVersion(s,ana,model.ref.id,input,1,'version-one',ctx)) instanceof Denied);
  const idp=await TestIdp.start();
  const api=buildApp({context:{readiness:[],db:w.app,registeredModels:ml,security:{catalog:w.catalog,search:w.search,policy:{versionKey:w.policyKey},identity:createIdentityService({config:idp.config()})}},modules:[modelsModule]});
  try{
   await w.run(A,s=>grantMembership(s,{actor:admin.principal,requestId:'member'},{workspaceId:WS,subjectId:'ana',subjectKind:'human',groups:[]}));
   const token=await w.run(A,s=>createCredential(s,ana,{name:'serve',expiresAt:new Date(Date.now()+3600000).toISOString(),scopes:[{family:'tess',access:'write'}]},'serve-token','pat'));
   assert.ok('secret' in token);
   const auth={authorization:'Bearer '+token.secret},path='/v1/registered-models/'+model.ref.id;
   const post=(url:string,payload:Record<string,unknown>,revision:number,key:string)=>api.inject({method:'POST',url,payload,headers:{...auth,'if-match':'"'+revision+'"','idempotency-key':key}});
   const portable={format:'datacube-portable-model-v1',link:'logistic',features:['temperature'],coefficients:[1],intercept:0};
   assert.equal((await post(path+'/versions',{portable:{...portable,coefficients:[1,2]}},12,'bad-portable')).statusCode,400);
   const imported=await post(path+'/versions',{portable},12,'import-model');
   assert.equal(imported.statusCode,201,imported.body);
   assert.equal(imported.json().number,3);
   assert.equal(imported.json().serving.supported,true);
   assert.deepEqual(imported.json().signature.inputs.columns,[{name:'temperature',type:'double',nullable:false}]);
   assert.equal((await post(path+'/versions',{portable},12,'import-model')).json().number,3);
   const enabled=await post(path+'/commands',{op:'serveVersion',version:3,enabled:true},13,'serve-import');
   assert.equal(enabled.statusCode,200,enabled.body);
   const versionDetail=await api.inject({url:path+'/versions/3',headers:auth});
   assert.equal(versionDetail.statusCode,200,versionDetail.body);
   const url='/v1/model-endpoints/'+versionDetail.json().serving.endpoint.id;
   assert.equal((await api.inject({url})).statusCode,401);
   const endpoint=await api.inject({url,headers:auth});assert.equal(endpoint.statusCode,200,endpoint.body);
   assert.ok(isValid('ModelEndpoint',endpoint.json()));
   const scored=await post(url+'/invocations',{instances:[[0],[2]]},1,'score-import');
   assert.equal(scored.statusCode,200,scored.body);
   assert.deepEqual(scored.json().predictions,[.5,1/(1+Math.exp(-2))]);
   const traceId=scored.json().traceId;
   assert.equal(typeof traceId,'string');
   assert.equal((await post(url+'/invocations',{instances:[[0],[2]]},1,'score-import')).json().traceId,traceId);
   const traces=path+'/versions/3/traces';
   const list=await api.inject({url:traces,headers:auth});
   assert.equal(list.statusCode,200,list.body);
   assert.ok(isValid('RegisteredModelTracePage',list.json()));
   assert.equal(list.json().items.length,1);
   const [trace]=list.json().items;
   assert.equal(trace.id,traceId);
   assert.equal(trace.rowCount,2);
   assert.deepEqual(trace.spans.map((span:{name:string})=>span.name),['authorize','predict']);
   assert.ok(trace.spans.every((span:{durationMicros:number;offsetMicros:number})=>span.durationMicros+span.offsetMicros<=trace.durationMicros));
   assert.equal((await api.inject({url:traces+'?traceId=missing',headers:auth})).json().items.length,0);
   assert.equal((await api.inject({url:traces+'?traceId='+traceId,headers:auth})).json().items[0].id,traceId);
   assert.equal((await api.inject({url:traces})).statusCode,401);
   const carol=human('carol');
   await w.run(A,s=>grantMembership(s,{actor:admin.principal,requestId:'member'},{workspaceId:WS,subjectId:'carol',subjectKind:'human',groups:[]}));
   await w.rule(A,{policyId:'carol-catalog',subject:{kind:'human',id:'carol'},resource:{kind:'catalog',id:'lab'},operations:['use_catalog']});
   await w.rule(A,{policyId:'carol-model-reader',subject:{kind:'human',id:'carol'},resource:{kind:'schema',id:'lab.ml'},operations:['read','use_schema']});
   const carolBearer=await idp.token({sub:'carol',tenant:A,workspace:WS,scope:'datacube.read'});
   const restricted=await api.inject({url:traces+'?traceId='+traceId,headers:{authorization:'Bearer '+carolBearer}});
   assert.equal(restricted.statusCode,200,restricted.body);
   assert.deepEqual(restricted.json().items,[]);
   assert.equal((await w.run(B,s=>s.query('SELECT * FROM tess.model_traces'))).rowCount,0);
   assert.equal((await w.run(A,s=>s.query('DELETE FROM tess.model_traces WHERE trace_id=$1',[traceId]))).rowCount,0);
   await w.run(A,s=>s.query(`INSERT INTO tess.model_traces(tenant_id,workspace_id,model_id,version_no,trace_id,subject_id,started_at,trace)
    VALUES($1,$2,$3,3,'expired',$4,current_timestamp-interval '31 days',$5)`,[A,WS,model.ref.id,ana.principal.subjectId,JSON.stringify({...trace,id:'expired'})]));
   assert.deepEqual((await api.inject({url:traces+'?traceId=expired',headers:auth})).json().items,[]);
   const scanner=createJobScanner({connectionString:w.testDb.systemUrl});
   try{assert.ok((await scanner.tenants()).includes(A));}finally{await scanner.close();}
   assert.equal(await w.run(B,s=>expireModelTraces(s)),0);
   assert.equal(await w.run(A,s=>expireModelTraces(s)),1);
   assert.equal(await w.run(A,s=>expireModelTraces(s)),0);
   assert.equal((await api.inject({url:traces,headers:auth})).json().items.length,1);
   // DAT-248 (MLX-11): Change owner by whoever has the grant (not the owner) and Activity log with real author and date.
   const revisionNow=async()=>(await w.run(A,async s=>unwrap(await ml.get(s,ana,model.ref.id,ctx)))).model.revision;
   assert.ok(await w.run(A,async s=>ml.command(s,carol,model.ref.id,{op:'owner',ownerSubjectId:'carol'},await revisionNow(),'carol-owner',ctx)) instanceof Denied);
   assert.ok(await w.run(A,async s=>ml.command(s,bob,model.ref.id,{op:'owner',ownerSubjectId:'carol'},await revisionNow(),'bob-owner-no-grant',ctx)) instanceof Denied);
   await w.rule(A,{policyId:'bob-model-granter',subject:{kind:'human',id:'bob'},resource:{kind:'schema',id:'lab.ml'},operations:['grant']});
   assert.equal((await w.run(A,async s=>unwrap(await ml.get(s,bob,model.ref.id,ctx)))).canChangeOwner,true);
   const handed=await w.run(A,async s=>ml.command(s,bob,model.ref.id,{op:'owner',ownerSubjectId:'carol'},await revisionNow(),'bob-owner-grant',ctx));
   assert.ok(!(handed instanceof Denied),'who has the grant changes the owner');
   assert.equal(unwrap(handed).ownerSubjectId,'carol');
   const activityUrl=path+'/activity';
   const activity=await api.inject({url:activityUrl+'?limit=100',headers:auth});
   assert.equal(activity.statusCode,200,activity.body);
   assert.ok(isValid('RegisteredModelEventPage',activity.json()));
   const events=activity.json().items as {id:string;kind:string;version:number|null;actor:string;occurredAt:string;detail:Record<string,unknown>}[];
   const kinds=events.map(e=>e.kind);
   for(const kind of ['model_created','version_registered','alias_set','version_tags','deployment_job','serving_changed','trashed','restored','owner_changed'])assert.ok(kinds.includes(kind),kind);
   assert.deepEqual(events.map(e=>e.occurredAt),[...events.map(e=>e.occurredAt)].sort().reverse());
   assert.deepEqual(events[0],{...events[0]!,kind:'owner_changed',actor:'bob',version:null,detail:{fromOwner:'ana',toOwner:'carol'}});
   assert.deepEqual(events.find(e=>e.kind==='alias_set'),{...events.find(e=>e.kind==='alias_set')!,actor:'ana',version:1,detail:{alias:'Champion'}});
   assert.deepEqual(events.find(e=>e.id==='version-2')?.detail,{jobId:'deploy',runId:'run-two'});
   assert.equal(events.find(e=>e.id==='model-created')?.actor,'ana');
   assert.ok(!JSON.stringify(events).includes('stage'),'log does not load tag content');
   const forThree=(await api.inject({url:activityUrl+'?version=3',headers:auth})).json().items as typeof events;
   assert.ok(forThree.some(e=>e.id==='version-3')&&forThree.some(e=>e.kind==='serving_changed'&&e.version===3&&e.detail.enabled===true)&&forThree.every(e=>e.version===3||e.version===null));
   assert.ok(!forThree.some(e=>e.kind==='version_tags'||e.kind==='alias_set'));
   const pageOne=(await api.inject({url:activityUrl+'?limit=2',headers:auth})).json();
   assert.equal(pageOne.items.length,2);assert.ok(pageOne.nextCursor);
   const pageTwo=(await api.inject({url:activityUrl+'?limit=2&cursor='+encodeURIComponent(pageOne.nextCursor),headers:auth})).json();
   assert.deepEqual(pageTwo.items.map((e:{id:string})=>e.id),events.slice(2,4).map(e=>e.id));
   assert.equal((await api.inject({url:activityUrl})).statusCode,401);
   assert.equal((await api.inject({url:activityUrl+'?version=0',headers:auth})).statusCode,400);
   // Anyone who doesn't read the template (or version), another tenant and another workspace don't see the log.
   assert.ok(await w.run(A,s=>ml.activity(s,human('dave'),model.ref.id,{},ctx)) instanceof Denied);
   assert.ok(await w.run(B,s=>ml.activity(s,human('ana',B),model.ref.id,{},ctx)) instanceof Denied);
   assert.ok(await w.run(A,s=>ml.activity(s,{...ana,principal:{...ana.principal,workspaceId:'other'}},model.ref.id,{},ctx)) instanceof Denied);
   assert.ok(await w.run(A,s=>ml.activity(s,ana,model.ref.id,{version:1},ctx)) instanceof Denied);
   assert.ok(await w.run(A,s=>ml.activity(s,ana,model.ref.id,{version:99},ctx)) instanceof Denied);
   assert.equal((await w.run(B,s=>s.query('SELECT * FROM tess.registered_model_events'))).rowCount,0);
   assert.equal((await w.run(A,s=>s.query('SELECT * FROM tess.registered_model_events WHERE kind=$1',['owner_changed']))).rowCount,1);
  }finally{await api.close();await idp.stop();}
  for(const name of ['page_a','page_c','page_d'])await w.run(A,async s=>unwrap(await ml.create(s,ana,{registry:'catalog',name:'lab.ml.'+name},name,ctx)));
  await w.run(A,async s=>unwrap(await ml.create(s,bob,{registry:'catalog',name:'lab.bob.page_b'},'page-b',ctx)));
  const first=await w.run(A,s=>ml.list(s,ana,{registry:'catalog',q:'page_',sort:'name',limit:2},ctx));assert.deepEqual(first.items.map(m=>m.name),['page_a','page_c']);assert.ok(first.nextCursor);
  const second=await w.run(A,s=>ml.list(s,ana,{registry:'catalog',q:'page_',sort:'name',limit:2,cursor:first.nextCursor!},ctx));assert.deepEqual(second.items.map(m=>m.name),['page_d']);
 }finally{await w.close();}
});

test('Models: namespace with models requires force; recreate never resurrect old record',async()=>{
 const w=await buildWorld();try{
  const admin=human('admin',A,['admins']),ml=createRegisteredModelsService({catalog:w.catalog,policy:{versionKey:w.policyKey},cursorKey:w.cursorKey});
  for(const kind of ['catalog','schema'])await w.rule(A,{policyId:'admin-'+kind,subject:{kind:'group',id:'admins'},resource:{kind},operations:['create','read','write','delete','use_catalog','use_schema','create_schema']});
  await w.run(A,async s=>{unwrap(await w.catalog.createCatalog(s,admin,{name:'lab'},'catalog',ctx));unwrap(await w.catalog.createSchema(s,admin,'lab',{name:'ml'},'schema',ctx));});
  const model=await w.run(A,async s=>unwrap(await ml.create(s,admin,{registry:'catalog',name:'lab.ml.humidity'},'model',ctx)));
  await w.run(A,async s=>unwrap(await w.catalog.updateSchemaMetadata(s,admin,'lab','ml',{name:'registry'},1,'rename-schema',ctx)));
  const renamed=await w.run(A,async s=>unwrap(await ml.get(s,admin,model.ref.id,ctx)));assert.equal(renamed.model.location,'lab.registry');
  const no=await w.run(A,s=>w.catalog.deleteNamespace(s,admin,{catalog:'lab',schema:'registry'},2,'no-force',false,ctx));assert.ok(no instanceof Denied);assert.equal(no.refusal.status,409);
  assert.ok(!(await w.run(A,s=>ml.get(s,admin,model.ref.id,ctx)) instanceof Denied));
  const yes=await w.run(A,s=>w.catalog.deleteNamespace(s,admin,{catalog:'lab',schema:'registry'},2,'force',true,ctx));assert.ok(!(yes instanceof Denied));
  await w.run(A,async s=>unwrap(await w.catalog.createSchema(s,admin,'lab',{name:'registry'},'schema-again',ctx)));
  assert.ok(await w.run(A,s=>ml.command(s,admin,model.ref.id,{op:'restore'},3,'restore-old',ctx)) instanceof Denied);
  assert.ok(await w.run(A,s=>ml.create(s,admin,{registry:'catalog',name:'lab.ml.humidity'},'model',ctx)) instanceof Denied);
  assert.equal((await w.run(A,s=>ml.list(s,admin,{registry:'catalog',trash:true},ctx))).items.length,0);
 }finally{await w.close();}
});
