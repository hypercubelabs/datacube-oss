import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createTestDb} from '@datacube/db/pg-helpers';
import {createCatalogService,unwrap} from '@datacube/catalog';
import {FakeSnapshotPublisher} from '@datacube/catalog/testing';
import {grantMembership} from '@datacube/identity';
import {publishPolicy} from '@datacube/policy';
import {Refusal} from '@datacube/contracts-ts';
import {createRunsService,executionIdentity,registerComputePool,getArtifactByDigest} from '@datacube/runs';
import {adminContext,seedCatalogEngine,seedDuckdbEngine} from '@datacube/runs/testing';
import {identityOf,must} from '../../../runs/test/pg/world.ts';
import {createVisualPrepService} from '../../src/visual-prep.ts';
import {pipelineLineageBindings} from '../../src/lineage.ts';
const A='tenant-a',WS='ws-1',c={requestId:'dat199-proof'},D=`sha256:${'1'.repeat(64)}`;
test('receita/CAS/isolamento, preview admitted and Output only completed with confirmed snapshot',async()=>{
 const db=await createTestDb();try{
  const app=db.openApp(2),i=identityOf(A,'ana'),admin=adminContext(A,WS),policy={versionKey:randomBytes(32)};
  const catalog=createCatalogService({policy,cursorKey:randomBytes(32),publisher:new FakeSnapshotPublisher()});
  const runs=createRunsService({policy,outputs:{head:(s,ws,id)=>catalog.datasetHead(s,ws,id)},publisher:{async publish(s,input){const identity=await executionIdentity(s,input.run.spec.principal,{refreshPrincipal:true});assert.ok(identity);const output=input.run.spec.outputs[0]!;const receipt=unwrap(await catalog.commitSnapshot(s,identity,{commit:input.commit,operation:'replace_snapshot',schema:output.schema,format:'iceberg',physicalBinding:{...output.resource,kind:'iceberg-binding',version:'1'}},c));return {outputs:receipt.outputs,outputChecksums:receipt.outputChecksums};}}});
  const service=createVisualPrepService({catalog,runs,policy});const call=<T>(fn:Parameters<typeof app.withTenant<T>>[1])=>app.withTenant(A,fn);
  await call(async s=>{
   await grantMembership(s,admin,{workspaceId:WS,subjectId:'ana',subjectKind:'human',groups:['analysts']});
   for(const kind of ['pipeline','runtime','query','engine','compute_pool','dataset','catalog','schema','run'])await publishPolicy(s,admin,{workspaceId:WS,policyId:`vp-${kind}`,subject:{kind:'group',id:'analysts'},resource:{kind},operations:['create','read','write','execute','replace_snapshot','cancel'],allowedColumns:['id','region','category','amount','active']});
   await catalog.ensureDefaultNamespaces(s,WS,{principal:i.principal,requestId:c.requestId});
   await seedCatalogEngine(s,admin,WS,'python-data');await seedDuckdbEngine(s,admin,WS);
  });
  const source={id:'source',type:'source',name:'Example source',position:{x:0,y:0},config:{sample:'local-sample'}};
  const output={id:'output',type:'output',name:'Output',position:{x:260,y:0},config:{destination:'workspace.default.visual_result'}};
  const body={name:'Example preparation',document:{nodes:[source,output],edges:[{id:'edge',source:'source',target:'output'}]}};
  const recipe=await call(s=>service.put(s,i,null,body,null,'create',c));assert.equal(recipe.version,'v1');
  assert.deepEqual(await call(s=>service.put(s,i,null,body,null,'create',c)),recipe);
  const next=await call(s=>service.put(s,i,recipe.id,{...body,name:'Updated preparation'},recipe.revision,'save',c));assert.equal(next.version,'v2');
  await assert.rejects(call(s=>service.put(s,i,recipe.id,body,recipe.revision,'stale',c)),(e:unknown)=>e instanceof Refusal&&e.code==='revision_conflict');
  assert.equal((await call(s=>service.list(s,i,null,c))).items.length,1);
  await assert.rejects(call(s=>service.get(s,identityOf(A,'outsider',{groups:[]}),recipe.id,c)),(e:unknown)=>e instanceof Refusal&&e.status===404);
  await assert.rejects(app.withTenant('tenant-b',s=>service.get(s,identityOf('tenant-b','ana'),recipe.id,c)),(e:unknown)=>e instanceof Refusal&&e.status===404);
  await assert.rejects(call(s=>service.get(s,identityOf(A,'ana',{workspaceId:'ws-other'}),recipe.id,c)),(e:unknown)=>e instanceof Refusal&&e.status===404);
  assert.equal((await app.withTenant('tenant-b',s=>s.query('SELECT * FROM transformacao.visual_preparations'))).rowCount,0);
  await assert.rejects(call(s=>s.query('UPDATE transformacao.visual_preparations SET version_no=99')),/permission denied/);
  const preview=await call(s=>service.preview(s,i,recipe.id,{document:body.document,nodeId:'source'},'preview',c));assert.equal(preview.run.state,'queued');
  const run=await call(s=>service.run(s,i,recipe.id,next.revision,'run',c));assert.equal(run.state,'queued');
  assert.equal((await call(s=>service.run(s,i,recipe.id,next.revision,'run',c))).ref.id,run.ref.id);
  const history=await call(s=>service.history(s,i,recipe.id,c));assert.equal(history.items[0]!.run.state,'queued');
  const worker={subjectId:'dispatcher',workerId:'proof'};let claim=await call(s=>runs.claim(s,worker,c));assert.ok(claim);
  // The first clan can be Preview; cancel to reach Output without pretending SQL execution.
  if(claim.run.ref.id!==run.ref.id){const got=must(await call(s=>runs.getRun(s,i,claim!.run.ref.id,c)));await call(s=>runs.cancel(s,i,got.ref.id,{expectedRevision:got.revision,reason:'user'},{...c,key:'cancel-preview',ifMatch:got.revision}));claim=await call(s=>runs.claim(s,worker,c));}
  assert.ok(claim);assert.equal(claim.run.ref.id,run.ref.id);const frozen=claim;
  const artifact=await call(s=>getArtifactByDigest(s,WS,claim!.spec.definitionDigest));assert.ok(artifact?.content?.includes('duckdb.connect'));
  await call(s=>runs.heartbeat(s,worker,WS,run.ref.id,frozen.attempt.lease));
  const target=frozen.spec.outputs[0]!;assert.equal((await call(s=>catalog.datasetHead(s,WS,target.resource.id)))?.snapshotId,null);
  const committed=await call(s=>runs.commit(s,worker,WS,run.ref.id,{dataset:target.resource,expectedSnapshotId:target.expectedSnapshot,newSnapshotId:`snap-${frozen.attempt.id}`,metadataDigest:D,runId:run.ref.id,attemptId:frozen.attempt.id,fencingToken:frozen.attempt.lease.fencingToken,idempotencyKey:'commit-proof',validatedOutputDigest:D},{...c,key:'commit-proof'}));assert.ok(committed);
  assert.equal((await call(s=>service.history(s,i,recipe.id,c))).items[0]!.run.state,'succeeded');
  assert.ok(await call(s=>catalog.datasetHead(s,WS,target.resource.id)));
  const binding=await call(s=>pipelineLineageBindings(s,i,[run.ref.id],c,catalog));assert.ok('id' in binding[0]!.node);assert.equal(binding[0]!.node.id,recipe.id);
  // Lifecycle only of presentation in History; publication and lineage remain immutable.
  const historyRow=(await call(s=>service.history(s,i,recipe.id,c))).items[0]!;
  const runBefore=must(await call(s=>runs.getRun(s,i,run.ref.id,c))),datasetBefore=await call(s=>catalog.datasetHead(s,WS,target.resource.id));
  const writer=identityOf(A,'history-writer',{groups:[]});
  await call(async s=>{await grantMembership(s,admin,{workspaceId:WS,subjectId:'history-writer',subjectKind:'human',groups:[]});await publishPolicy(s,admin,{workspaceId:WS,policyId:'history-writer-recipe',subject:{kind:'human',id:'history-writer'},resource:{kind:'pipeline',id:recipe.id},operations:['read','write']});});
  await assert.rejects(call(s=>service.setHistoryArchived(s,writer,recipe.id,run.ref.id,{archived:true},1,'writer-history',c)),e=>e instanceof Refusal&&e.status===403);
  const archived=await call(s=>service.setHistoryArchived(s,i,recipe.id,run.ref.id,{archived:true},historyRow.historyRevision,'history-archive',c));
  assert.equal(archived.archived,true);assert.equal(archived.historyRevision,2);
  assert.deepEqual(await call(s=>service.setHistoryArchived(s,i,recipe.id,run.ref.id,{archived:true},1,'history-archive',c)),archived);
  assert.equal((await call(s=>service.history(s,i,recipe.id,c))).items.length,0);
  assert.equal((await call(s=>service.history(s,i,recipe.id,c,{archived:true}))).items[0]!.run.ref.id,run.ref.id);
  assert.equal((await call(s=>service.history(s,writer,recipe.id,c,{archived:true}))).items.length,0);
  assert.deepEqual(must(await call(s=>runs.getRun(s,i,run.ref.id,c))),runBefore);
  assert.deepEqual(await call(s=>catalog.datasetHead(s,WS,target.resource.id)),datasetBefore);
  assert.deepEqual(await call(s=>pipelineLineageBindings(s,i,[run.ref.id],c,catalog)),binding);
  assert.equal((await call(s=>service.get(s,i,recipe.id,c))).revision,next.revision);
  const repeated=await call(s=>service.run(s,i,recipe.id,next.revision,'run-after-history-archive',c));
  const repeatedSpec=(await call(s=>s.query('SELECT spec FROM fundacao.runs WHERE run_id=$1',[repeated.ref.id]))).rows[0]!.spec;
  assert.equal(repeatedSpec.outputs[0].resource.id,target.resource.id,'last entry file saves destination');
  await assert.rejects(call(s=>service.setHistoryArchived(s,i,recipe.id,repeated.ref.id,{archived:true},1,'active-history',c)),e=>e instanceof Refusal&&e.status===409);
  const back=await call(s=>service.setHistoryArchived(s,i,recipe.id,run.ref.id,{archived:false},2,'history-restore',c));assert.equal(back.historyRevision,3);assert.equal(back.archived,false);
  await assert.rejects(call(s=>service.setHistoryArchived(s,i,recipe.id,run.ref.id,{archived:true},1,'history-archive',c)),e=>e instanceof Refusal&&e.status===409);
  must(await call(s=>runs.cancel(s,i,repeated.ref.id,{expectedRevision:repeated.revision,reason:'user'},{...c,key:'cancel-history-repeat',ifMatch:repeated.revision})));
  // More than one page: hidden do not count; old archived entry remains restored.
  const pageRuns=[];
  for(let n=0;n<21;n++){
   const r=await call(s=>service.run(s,i,recipe.id,next.revision,'page-run-'+n,c));
   must(await call(s=>runs.cancel(s,i,r.ref.id,{expectedRevision:r.revision,reason:'user'},{...c,key:'cancel-page-'+n,ifMatch:r.revision})));pageRuns.push(r);
  }
  const page1=await call(s=>service.history(s,i,recipe.id,c));assert.equal(page1.items.length,20);assert.ok(page1.nextCursor);
  const page2=await call(s=>service.history(s,i,recipe.id,c,{cursor:page1.nextCursor!}));assert.equal(page2.items.length,3);assert.equal(new Set([...page1.items,...page2.items].map(v=>v.run.ref.id)).size,23);
  await call(s=>publishPolicy(s,admin,{workspaceId:WS,policyId:'history-one-run',subject:{kind:'human',id:'history-writer'},resource:{kind:'run',id:run.ref.id},operations:['read']}));
  const filtered=await call(s=>service.history(s,writer,recipe.id,c));assert.deepEqual(filtered.items.map(v=>v.run.ref.id),[run.ref.id]);assert.equal(filtered.nextCursor,null);
  for(const r of pageRuns)await call(s=>service.setHistoryArchived(s,i,recipe.id,r.ref.id,{archived:true},1,'archive-page-'+r.ref.id,c));
  const archived1=await call(s=>service.history(s,i,recipe.id,c,{archived:true}));assert.equal(archived1.items.length,20);assert.ok(archived1.nextCursor);
  const archived2=await call(s=>service.history(s,i,recipe.id,c,{archived:true,cursor:archived1.nextCursor!}));assert.equal(archived2.items.length,1);
  const oldest=archived2.items[0]!;assert.equal((await call(s=>service.setHistoryArchived(s,i,recipe.id,oldest.run.ref.id,{archived:false},oldest.historyRevision,'restore-old-page',c))).archived,false);
  // Cancellation before first snapshot does not disable the destination forever.
  const retryBody={...body,name:'Retry preparation',document:{nodes:[source,{...output,config:{destination:'workspace.default.retry_result'}}],edges:body.document.edges}};
  const retryRecipe=await call(s=>service.put(s,i,null,retryBody,null,'retry-create',c));
  const canceled=await call(s=>service.run(s,i,retryRecipe.id,retryRecipe.revision,'cancel-before-snapshot',c));
  await call(s=>runs.cancel(s,i,canceled.ref.id,{expectedRevision:canceled.revision,reason:'user'},{...c,key:'cancel-output',ifMatch:canceled.revision}));
  assert.equal((await call(s=>service.run(s,i,retryRecipe.id,retryRecipe.revision,'retry-after-cancel',c))).state,'queued');
  // Real source: revenue permissions do not allow dataset reading.
  const realBody={...body,name:'Real source',document:{nodes:[{...source,config:{sample:'workspace.default.visual_result'}},{...output,config:{destination:'workspace.default.real_result'}}],edges:body.document.edges}};
  const real=await call(s=>service.put(s,i,null,realBody,null,'real-create',c));
  const viewer=identityOf(A,'viewer',{groups:[]});
  await call(async s=>{await grantMembership(s,admin,{workspaceId:WS,subjectId:'viewer',subjectKind:'human',groups:[]});await publishPolicy(s,admin,{workspaceId:WS,policyId:'viewer-recipe',subject:{kind:'human',id:'viewer'},resource:{kind:'pipeline',id:real.id},operations:['read','execute']});});
  assert.equal((await call(s=>service.get(s,viewer,real.id,c))).canRun,true);
  await assert.rejects(call(s=>service.run(s,viewer,real.id,real.revision,'source-denied',c)),(e:unknown)=>e instanceof Refusal&&e.status===404);
  assert.equal((await call(s=>service.history(s,i,real.id,c))).items.length,0);
  const realRun=await call(s=>service.run(s,i,real.id,real.revision,'real-run',c));
  const spec=(await call(s=>s.query('SELECT spec FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[A,WS,realRun.ref.id]))).rows[0]!.spec;
  assert.equal(spec.inputs[0].resource.id,target.resource.id);assert.equal(spec.outputs.length,1);
  const avg={id:'avg',type:'aggregate',name:'Average',position:{x:100,y:0},config:{groupBy:[],column:'amount',operation:'average',as:'average_amount'}};
  const unsupported=await call(s=>service.put(s,i,null,{name:'Unsupported type',document:{nodes:[source,avg,output],edges:[{id:'a',source:'source',target:'avg'},{id:'b',source:'avg',target:'output'}]}},null,'unsupported',c));
  await assert.rejects(call(s=>service.run(s,i,unsupported.id,unsupported.revision,'no-double',c)),(e:unknown)=>e instanceof Refusal&&e.status===422);
  assert.equal((await call(s=>service.history(s,i,unsupported.id,c))).items.length,0);
  // The exclusion of the output does not remove access to the recipe or authorizes overwriting another table.
  unwrap(await call(s=>catalog.dropTable(s,i,{catalog:'workspace',schema:'default',table:'visual_result'},1,'drop-output',c)));
  const beforeMissing=(await call(s=>service.history(s,i,recipe.id,c))).items.length;
  await assert.rejects(call(s=>service.run(s,i,recipe.id,next.revision,'missing-output',c)),(e:unknown)=>e instanceof Refusal&&e.status===409&&e.details.some(d=>d.field==='output.destination'&&d.reason==='expired'));
  assert.equal((await call(s=>service.history(s,i,recipe.id,c))).items.length,beforeMissing);
  assert.equal((await call(s=>service.get(s,i,recipe.id,c))).canEdit,true);
  const replacement=await call(s=>service.put(s,i,recipe.id,{...body,document:{nodes:[source,{...output,config:{destination:'workspace.default.recovered_result'}}],edges:body.document.edges}},next.revision,'choose-new-output',c));
  assert.equal((await call(s=>service.run(s,i,recipe.id,replacement.revision,'run-new-output',c))).state,'queued');
  await assert.rejects(call(s=>service.run(s,viewer,recipe.id,replacement.revision,'other-user-output',c)),(e:unknown)=>e instanceof Refusal&&e.status===404);
 }finally{await db.drop();}
});
