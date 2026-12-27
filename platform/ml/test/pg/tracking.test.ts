import test from 'node:test';
import assert from 'node:assert/strict';
import {buildWorld,A,B,WS,human,ctx,refusalOf} from '../../../catalog/test/pg/world.ts';
import {Denied,ensureWorkspaceHome,unwrap} from '@datacube/catalog';
import {createRunsService,registerArtifact,contentDigest} from '@datacube/runs';
import {manifestFor,refOf} from '../../../runs/src/testing.ts';
import {createRegisteredModelsService,createExperimentsService} from '../../src/index.ts';
const point=(key:string,value:number,step=0)=>({key,value,step,observedAt:'2026-11-01T12:00:00Z'});
test('Tracking: RLS/Home, immutable/atomic logging, history and replay after Finish',async()=>{
 const w=await buildWorld();try{
  const ana=human('ana'),bob=human('bob'),models=createRegisteredModelsService({catalog:w.catalog,policy:{versionKey:w.policyKey},cursorKey:w.cursorKey}),tracking=createExperimentsService({catalog:w.catalog,policy:{versionKey:w.policyKey},cursorKey:w.cursorKey,models,runs:createRunsService({policy:{versionKey:w.policyKey}})});
  await w.run(A,s=>ensureWorkspaceHome(s,WS,{subjectId:'ana',email:'ana@example.invalid'},{principal:ana.principal,requestId:'home'}));
  const exp=await w.run(A,async s=>unwrap(await tracking.create(s,ana,{name:'Humidity'},'exp',ctx)));
  assert.equal((await w.run(A,async s=>unwrap(await tracking.create(s,ana,{name:'Humidity'},'exp',ctx)))).ref.id,exp.ref.id);
  const run=await w.run(A,async s=>unwrap(await tracking.createRun(s,ana,exp.ref.id,{name:'baseline'},'run',ctx)));
  const input={params:[{key:'depth',value:'4'}],metrics:[point('rmse',.42),point('accuracy',.79)]};
  const logged=await w.run(A,async s=>unwrap(await tracking.log(s,ana,run.ref.id,input,1,'batch',ctx)));assert.equal(logged.revision,2);
  assert.ok(await w.run(A,s=>tracking.getRun(s,bob,run.ref.id,ctx)) instanceof Denied);
  assert.ok(await w.run(B,s=>tracking.getRun(s,human('ana',B),run.ref.id,ctx)) instanceof Denied);
  assert.ok(await w.run(A,s=>tracking.getRun(s,{...ana,principal:{...ana.principal,workspaceId:'other'}},run.ref.id,ctx)) instanceof Denied);
  assert.equal((await w.run(B,s=>s.query('SELECT * FROM tess.experiment_runs'))).rowCount,0);
  const fail=await refusalOf(w.run(A,s=>tracking.log(s,ana,run.ref.id,{params:[{key:'depth',value:'9'}],metrics:[point('rmse',.1,1)]},2,'bad-param',ctx)));assert.equal(fail.status,409);
  assert.equal((await w.run(A,async s=>unwrap(await tracking.getRun(s,ana,run.ref.id,ctx)))).metrics.find(m=>m.key==='rmse')?.value,.42);
  assert.equal((await refusalOf(w.run(A,s=>tracking.log(s,ana,run.ref.id,{metrics:[point('rmse',.1)]},2,'bad-point',ctx)))).status,409);
  await w.run(A,async s=>unwrap(await tracking.log(s,ana,run.ref.id,{metrics:[point('rmse',.31,1)]},2,'point2',ctx)));
  const history=await w.run(A,async s=>unwrap(await tracking.metricHistory(s,ana,run.ref.id,{key:'rmse',limit:1},ctx)));assert.equal(history.items[0]?.value,.42);assert.ok(history.nextCursor);
  const rest=await w.run(A,async s=>unwrap(await tracking.metricHistory(s,ana,run.ref.id,{key:'rmse',limit:1,cursor:history.nextCursor!},ctx)));assert.equal(rest.items[0]?.value,.31);
  await w.run(A,async s=>unwrap(await tracking.runCommand(s,ana,run.ref.id,{op:'finish',state:'FINISHED'},3,'finish',ctx)));
  assert.equal((await w.run(A,async s=>unwrap(await tracking.log(s,ana,run.ref.id,input,1,'batch',ctx)))).state,'FINISHED');
  assert.equal((await refusalOf(w.run(A,s=>tracking.log(s,ana,run.ref.id,{metrics:[point('rmse',.2,2)]},4,'after-finish',ctx)))).status,409);
  const filtered=await w.run(A,async s=>unwrap(await tracking.runs(s,ana,exp.ref.id,{q:'metrics.rmse < 0.4 and params.depth = 4'},ctx)));assert.equal(filtered.items.length,1);
  await w.run(A,async s=>unwrap(await tracking.command(s,ana,exp.ref.id,{op:'trash'},1,'trash',ctx)));assert.ok(await w.run(A,s=>tracking.getRun(s,ana,run.ref.id,ctx)) instanceof Denied);
  await w.run(A,async s=>unwrap(await tracking.command(s,ana,exp.ref.id,{op:'restore'},2,'restore',ctx)));assert.equal((await w.run(A,async s=>unwrap(await tracking.getRun(s,ana,run.ref.id,ctx)))).params[0]?.value,'4');
  const quota=await w.run(A,async s=>unwrap(await tracking.createRun(s,ana,exp.ref.id,{name:'quota-boundary'},'quota-run',ctx)));
  await w.run(A,s=>s.query("INSERT INTO tess.experiment_metrics(tenant_id,workspace_id,run_id,metric_key,step,observed_at,value) SELECT $1,$2,$3,'quota',n,$4::timestamptz,1 FROM generate_series(0,99998) n",[A,WS,quota.ref.id,'2026-11-01T12:00:00Z']));
  const duplicates=Array.from({length:199},(_,n)=>point('quota',1,n));
  await w.run(A,async s=>unwrap(await tracking.log(s,ana,quota.ref.id,{metrics:[...duplicates,point('quota',1,99999)]},1,'fills-exactly',ctx)));
  await w.run(A,async s=>unwrap(await tracking.log(s,ana,quota.ref.id,{metrics:[point('quota',1,0)]},2,'repeat-equal-at-limit',ctx)));
  assert.equal((await refusalOf(w.run(A,s=>tracking.log(s,ana,quota.ref.id,{metrics:[point('quota',1,100000)]},3,'over-limit',ctx)))).status,429);
 }finally{await w.close();}
});

test('Tracking: Repealed source writes artifact; Models record is atomic and reauthorized',async()=>{
 const w=await buildWorld();try{
  const ana=human('ana'),admin=human('admin',A,['admins']),options={catalog:w.catalog,policy:{versionKey:w.policyKey},cursorKey:w.cursorKey},models=createRegisteredModelsService(options),runs=createRunsService({policy:options.policy}),tracking=createExperimentsService({...options,models,runs});
  await w.run(A,s=>ensureWorkspaceHome(s,WS,{subjectId:'ana',email:'ana@example.invalid'},{principal:ana.principal,requestId:'home'}));
  const exp=await w.run(A,async s=>unwrap(await tracking.create(s,ana,{name:'Humidity'},'exp',ctx))),run=await w.run(A,async s=>unwrap(await tracking.createRun(s,ana,exp.ref.id,{name:'candidate'},'run',ctx)));
  const asset=await w.asset(A,'pipeline','published-model'),bytes='example model bytes',hash=contentDigest(bytes),artifact=refOf(A,WS,'model',asset.ref.id,'1');
  await w.run(A,s=>registerArtifact(s,{actor:admin.principal,requestId:'artifact'},{manifest:manifestFor(artifact,'model',hash),content:bytes}));
  const source=await w.run(A,async s=>unwrap(await w.catalog.createVersion(s,admin,asset.ref.id,{branch:'main',parent:null,manifestDigest:hash,publish:true},asset.revision,'source',ctx)));
  await w.rule(A,{policyId:'ana-source',subject:{kind:'human',id:'ana'},resource:{kind:'pipeline',id:asset.ref.id},operations:['read']});
  await w.run(A,async s=>unwrap(await tracking.log(s,ana,run.ref.id,{artifacts:[{label:'model',source:source.ref,artifact,description:'Example declared model'}]},1,'artifact',ctx)));
  const data=await w.run(A,async s=>unwrap(await tracking.getRun(s,ana,run.ref.id,ctx))),id=data.artifacts[0]!.id;
  // DAT-248 (E6-23): The model lives in Catalog; ana writes in lab.ml and bob in lab.bob.
  for(const kind of ['catalog','schema'])await w.rule(A,{policyId:'admin-'+kind,subject:{kind:'group',id:'admins'},resource:{kind},operations:['create','read','write','delete','use_catalog','use_schema','create_schema']});
  await w.run(A,async s=>{unwrap(await w.catalog.createCatalog(s,admin,{name:'lab'},'catalog',ctx));for(const name of ['ml','bob'])unwrap(await w.catalog.createSchema(s,admin,'lab',{name},'schema-'+name,ctx));});
  for(const [who,schema] of [['ana','ml'],['bob','bob']] as const){await w.rule(A,{policyId:who+'-catalog',subject:{kind:'human',id:who},resource:{kind:'catalog',id:'lab'},operations:['use_catalog']});await w.rule(A,{policyId:who+'-schema',subject:{kind:'human',id:who},resource:{kind:'schema',id:'lab.'+schema},operations:['read','write','use_schema']});}
  const refusing=createExperimentsService({...options,runs,models:{...models,registerVersion:async()=>new Denied(403,'forbidden')}});
  assert.equal((await refusalOf(w.run(A,s=>refusing.registerModel(s,ana,run.ref.id,id,{create:{registry:'catalog',name:'lab.ml.no_orphan'}},2,'refused',ctx)))).status,403);
  assert.equal((await w.run(A,s=>s.query("SELECT * FROM tess.registered_models WHERE tenant_id=$1 AND workspace_id=$2 AND name='no_orphan'",[A,WS]))).rowCount,0);
  const registered=await w.run(A,async s=>unwrap(await tracking.registerModel(s,ana,run.ref.id,id,{create:{registry:'catalog',name:'lab.ml.humidity_model'}},2,'register',ctx)));assert.equal(registered.number,1);
  assert.equal((await w.run(A,async s=>unwrap(await tracking.registerModel(s,ana,run.ref.id,id,{create:{registry:'catalog',name:'lab.ml.humidity_model'}},2,'register',ctx)))).ref.version,'v1');
  assert.equal((await w.run(A,async s=>unwrap(await tracking.experimentModels(s,ana,exp.ref.id,{},ctx)))).items.length,1);
  const lineage=(i:typeof ana)=>w.run(A,s=>tracking.modelLineage(s,i,registered.model.id,registered.number,ctx));
  assert.deepEqual(await lineage(ana),{experimentId:exp.ref.id,runId:run.ref.id});
  const bob=human('bob');
  assert.equal(await lineage(bob),null);
  await w.rule(A,{policyId:'ana-bob-schema',subject:{kind:'human',id:'ana'},resource:{kind:'schema',id:'lab.bob'},operations:['read','write','use_schema']});
  const privateModel=await w.run(A,async s=>unwrap(await models.create(s,bob,{registry:'catalog',name:'lab.bob.private_model'},'bob-model',ctx)));
  await w.run(A,async s=>unwrap(await tracking.registerModel(s,ana,run.ref.id,id,{modelId:privateModel.ref.id,modelRevision:1},3,'private-model-link',ctx)));
  await w.rule(A,{policyId:'ana-bob-schema',subject:{kind:'human',id:'ana'},resource:{kind:'schema',id:'lab.bob'},operations:['read','write','use_schema'],expiresAt:new Date(0)});
  const visible=await w.run(A,async s=>unwrap(await tracking.getRun(s,ana,run.ref.id,ctx)));assert.equal(visible.artifacts[0]!.models.length,1);assert.equal(visible.artifacts[0]!.models[0]!.model?.id,registered.model.id);
  assert.equal((await w.run(A,async s=>unwrap(await tracking.experimentModels(s,ana,exp.ref.id,{},ctx)))).items.length,1);
  await w.rule(A,{policyId:'ana-source',subject:{kind:'human',id:'ana'},resource:{kind:'pipeline',id:asset.ref.id},operations:['read'],expiresAt:new Date(0)});
  const hidden=await w.run(A,async s=>unwrap(await tracking.getArtifact(s,ana,run.ref.id,id,ctx)));assert.equal(hidden.state,'unavailable');assert.equal(hidden.source,null);assert.equal(hidden.signature,null);assert.equal(hidden.label,'');assert.deepEqual(hidden.models,[]);
  assert.ok(await w.run(A,s=>tracking.registerModel(s,ana,run.ref.id,id,{create:{registry:'catalog',name:'lab.ml.humidity_model'}},2,'register',ctx)) instanceof Denied);
  await w.rule(A,{policyId:'ana-source',subject:{kind:'human',id:'ana'},resource:{kind:'pipeline',id:asset.ref.id},operations:['read']});
  await w.run(A,s=>s.query("INSERT INTO fundacao.deletion_ledger(tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES($1,$2,'tracking-artifact',$3,'administrative')",[A,WS,id]));
  assert.ok(await w.run(A,s=>tracking.getArtifact(s,ana,run.ref.id,id,ctx)) instanceof Denied);
  assert.deepEqual((await w.run(A,async s=>unwrap(await tracking.getRun(s,ana,run.ref.id,ctx)))).artifacts,[]);
  assert.equal(await lineage(ana),null);
  assert.ok(await w.run(A,s=>tracking.registerModel(s,ana,run.ref.id,id,{create:{registry:'catalog',name:'lab.ml.humidity_model'}},2,'register',ctx)) instanceof Denied);
 }finally{await w.close();}
});

test('Tracking: log_model creates the execution registrable template artifact',async()=>{
 const w=await buildWorld();try{
  const ana=human('ana'),bob=human('bob'),admin=human('admin',A,['admins']),options={catalog:w.catalog,policy:{versionKey:w.policyKey},cursorKey:w.cursorKey},models=createRegisteredModelsService(options),tracking=createExperimentsService({...options,models,runs:createRunsService({policy:options.policy})});
  await w.run(A,s=>ensureWorkspaceHome(s,WS,{subjectId:'ana',email:'ana@example.invalid'},{principal:ana.principal,requestId:'home'}));
  for(const kind of ['catalog','schema'])await w.rule(A,{policyId:'admin-'+kind,subject:{kind:'group',id:'admins'},resource:{kind},operations:['create','read','write','delete','use_catalog','use_schema','create_schema']});
  await w.run(A,async s=>{unwrap(await w.catalog.createCatalog(s,admin,{name:'lab'},'catalog',ctx));unwrap(await w.catalog.createSchema(s,admin,'lab',{name:'ml'},'schema-ml',ctx));});
  await w.rule(A,{policyId:'ana-catalog',subject:{kind:'human',id:'ana'},resource:{kind:'catalog',id:'lab'},operations:['use_catalog']});
  await w.rule(A,{policyId:'ana-schema',subject:{kind:'human',id:'ana'},resource:{kind:'schema',id:'lab.ml'},operations:['read','write','use_schema']});
  await w.rule(A,{policyId:'ana-assets',subject:{kind:'human',id:'ana'},resource:{kind:'pipeline'},operations:['create','read','write','delete']});
  const exp=await w.run(A,async s=>unwrap(await tracking.create(s,ana,{name:'Humidity'},'exp',ctx))),run=await w.run(A,async s=>unwrap(await tracking.createRun(s,ana,exp.ref.id,{name:'logged'},'run',ctx)));
  const portable={format:'datacube-portable-model-v1',link:'linear',features:['temperature'],coefficients:[2],intercept:1},body={models:[{artifactPath:'model',portable,description:'Linear model'}]};
  const logged=await w.run(A,async s=>unwrap(await tracking.log(s,ana,run.ref.id,body,1,'log-model',ctx)));assert.equal(logged.revision,2);
  const assets=()=>w.run(A,s=>s.query("SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND name LIKE 'model-model-%'",[A,WS])).then(r=>r.rowCount);
  assert.equal(await assets(),1);
  // Repeat with the same Idempotency-Key returns the same result and does not duplicate.
  assert.equal((await w.run(A,async s=>unwrap(await tracking.log(s,ana,run.ref.id,body,1,'log-model',ctx)))).revision,2);assert.equal(await assets(),1);
  const detail=await w.run(A,async s=>unwrap(await tracking.getRun(s,ana,run.ref.id,ctx)));assert.equal(detail.artifacts.length,1);assert.equal(detail.artifacts[0]!.label,'model');assert.equal(detail.artifacts[0]!.canRegister,true);assert.equal(detail.artifacts[0]!.state,'available');
  const id=detail.artifacts[0]!.id,registered=await w.run(A,async s=>unwrap(await tracking.registerModel(s,ana,run.ref.id,id,{create:{registry:'catalog',name:'lab.ml.logged_model'}},2,'register',ctx)));assert.equal(registered.number,1);
  assert.deepEqual(await w.run(A,s=>tracking.modelLineage(s,ana,registered.model.id,registered.number,ctx)),{experimentId:exp.ref.id,runId:run.ref.id});
  // Invalid content: unknown format (contract) and columns other than coefficients.
  const bad=(portable:unknown,key:string)=>refusalOf(w.run(A,s=>tracking.log(s,ana,run.ref.id,{models:[{artifactPath:'other',portable,description:''}]},3,key,ctx)));
  assert.equal((await bad({...portable,format:'pickle'},'bad-format')).status,400);
  assert.equal((await bad({...portable,coefficients:[1,2]},'bad-length')).status,400);
  assert.equal(await assets(),1);
  // Without writing in execution or other tenant: refuse without leaking existence.
  assert.ok(await w.run(A,s=>tracking.log(s,bob,run.ref.id,{models:[{artifactPath:'bob',portable,description:''}]},3,'bob',ctx)) instanceof Denied);
  assert.ok(await w.run(B,s=>tracking.log(s,human('ana',B),run.ref.id,{models:[{artifactPath:'ana-b',portable,description:''}]},3,'other-tenant',ctx)) instanceof Denied);
  // Those who create and write in pipeline but do not read: 404 and nothing becomes orphaned (active, artifact, version).
  const carol=human('carol'),count=()=>w.run(A,async s=>[(await s.query('SELECT 1 FROM fundacao.assets')).rowCount,(await s.query('SELECT 1 FROM fundacao.artifacts')).rowCount,(await s.query('SELECT 1 FROM fundacao.versions')).rowCount]);
  await w.run(A,s=>ensureWorkspaceHome(s,WS,{subjectId:'carol',email:'carol@example.invalid'},{principal:carol.principal,requestId:'home-carol'}));
  await w.rule(A,{policyId:'carol-assets',subject:{kind:'human',id:'carol'},resource:{kind:'pipeline'},operations:['create','write']});
  const cexp=await w.run(A,async s=>unwrap(await tracking.create(s,carol,{name:'Carol'},'cexp',ctx))),crun=await w.run(A,async s=>unwrap(await tracking.createRun(s,carol,cexp.ref.id,{name:'c'},'crun',ctx)));
  const before=await count();
  assert.equal((await refusalOf(w.run(A,s=>tracking.log(s,carol,crun.ref.id,{models:[{artifactPath:'model',portable,description:''}]},1,'carol-log',ctx)))).status,404);
  assert.deepEqual(await count(),before);
  // The origin asset of the logged model cannot be directly excluded.
  const src=(await w.run(A,s=>s.query<{asset_id:string}>("SELECT asset_id FROM fundacao.assets WHERE name LIKE 'model-model-%'"))).rows[0]!.asset_id;
  assert.equal((await refusalOf(w.run(A,s=>w.catalog.tombstoneAsset(s,ana,src,'user_request',ctx)))).status,409);
  // Execution terminated does not accept log_model.
  await w.run(A,async s=>unwrap(await tracking.runCommand(s,ana,run.ref.id,{op:'finish',state:'FINISHED'},3,'finish',ctx)));
  assert.equal((await refusalOf(w.run(A,s=>tracking.log(s,ana,run.ref.id,{models:[{artifactPath:'late',portable,description:''}]},4,'late',ctx)))).status,409);
  assert.equal(await assets(),1);
 }finally{await w.close();}
});
