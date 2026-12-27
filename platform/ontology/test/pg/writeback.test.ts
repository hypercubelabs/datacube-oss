import test from 'node:test';
import assert from 'node:assert/strict';
import {unwrap,Denied} from '../../src/index.ts';
import {assertNoKeyDependents,ontologyKeyDependents} from '../../src/key-change.ts';
import {loadType} from '../../src/model.ts';
import {A,WS,buildWorld,ctx,modeler,human,str,digestOf} from './world.ts';
import {createWritebackWorker} from '../../../../workers/dispatcher/src/writeback-worker.ts';
import type {StageRequest} from '../../../../workers/dispatcher/src/staging.ts';
import type {LogicalSchema,ObjectTypeRequest,TypedValue} from '@datacube/contracts-ts';

/** The lines that the preparation receives in lots. */
const rowsOf=async(req:StageRequest):Promise<TypedValue[][]>=>{if(!req.feed)throw new Error('feed expected');const rows:TypedValue[][]=[];await req.feed(async batch=>{rows.push(...batch);});return rows;};

test('writeback captures editions, publishes attempt and reconciles projected removal',async()=>{
 const w=await buildWorld();
 try{
  const source=await w.dataset(A,'wb-source');
  const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'string',nullable:false}]};
  await w.rule(A,{policyId:'wb-source-read',subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id:source},operations:['read'],allowedColumns:['id']});
  await w.rule(A,{policyId:'wb-type',subject:{kind:'human',id:'modeler'},resource:{kind:'object-type',id:'wbItem'},operations:['create','read','write'],allowedColumns:['id','note']});
  await w.rule(A,{policyId:'wb-create-dataset',subject:{kind:'human',id:'modeler'},resource:{kind:'dataset'},operations:['create']});
  await w.rule(A,{policyId:'wb-create-schema',subject:{kind:'human',id:'modeler'},resource:{kind:'schema',id:'workspace.default'},operations:['create']});
  await w.run(A,s=>w.catalog.ensureDefaultNamespaces(s,WS,{principal:modeler().principal,requestId:ctx.requestId}));
  const first=await w.commit(A,source,{expected:null,next:'wbs1',schema,rows:[[str('1')]]});
  const definition:ObjectTypeRequest={typeId:'wbItem',identifierProperty:'id',properties:[{column:schema.columns[0]!,owner:'source',derivation:null},{column:{name:'note',type:'string',nullable:true},owner:'operational',derivation:null}],interfaces:[],relations:[],projection:{dataset:first.outputs[0]!.resource,strategy:'materialized'}};
  await w.createType(A,definition,'wb-type-create');await w.run(A,s=>w.ontology.projectType(s,WS,'wbItem',ctx));
  const request={destination:{catalog:'workspace',schema:'default',table:'wb_item_overlay',mode:'create'}};
  const configured=unwrap(await w.run(A,s=>w.ontology.configureWriteback(s,modeler(),'wbItem',request,1,'wb-config',ctx)));
  assert.equal(configured.ref.version,'v2');
  const media={column:{name:'photo',type:'media' as const,nullable:true,allowedVolumeIds:[]},owner:'operational' as const,derivation:null};
  const unsafeEvolution={...definition,properties:[...definition.properties,media],projection:{...definition.projection,writeback:{dataset:configured.projection.writeback!,mode:'latest-overlay' as const}}};
  await assert.rejects(w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'wbItem',unsafeEvolution,2,'media-evolution',ctx)),{code:'capability_unsupported'});
  assert.equal(unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'wbItem','current',ctx))).ref.version,'v2');
  const unsafeDefinition={...definition,typeId:'wbMedia',properties:[...definition.properties,media]};
  await w.rule(A,{policyId:'wb-media-type',subject:{kind:'human',id:'modeler'},resource:{kind:'object-type',id:'wbMedia'},operations:['create','read','write'],allowedColumns:['id','note','photo']});
  await w.createType(A,unsafeDefinition,'wb-media-type');
  await assert.rejects(w.run(A,s=>w.ontology.configureWriteback(s,modeler(),'wbMedia',{destination:{catalog:'workspace',schema:'default',table:'unsafe_overlay',mode:'create'}},1,'wb-media-config',ctx)),{code:'capability_unsupported'});
  assert.equal(await w.run(A,s=>w.catalog.tableExists(s,WS,{catalog:'workspace',schema:'default',table:'unsafe_overlay'})),false);
  assert.deepEqual(unwrap(await w.run(A,s=>w.ontology.configureWriteback(s,modeler(),'wbItem',request,1,'wb-config',ctx))),configured);
  const initialStatus=unwrap(await w.run(A,s=>w.ontology.getWritebackStatus(s,modeler(),'wbItem',ctx)));
  unwrap(await w.run(A,s=>w.ontology.applyActionEdits(s,modeler(),[{kind:'modifyObject',typeId:'wbItem',objectId:'wbItem:1',properties:{note:str('simulation')},entry:0,rule:0}],true,ctx)));
  assert.equal(unwrap(await w.run(A,s=>w.ontology.getWritebackStatus(s,modeler(),'wbItem',ctx))).editSequence,initialStatus.editSequence);
  const current=unwrap(await w.run(A,s=>w.ontology.getObject(s,modeler(),'wbItem:1',ctx)));
  unwrap(await w.run(A,s=>w.ontology.writeOperational(s,modeler(),'wbItem:1',{note:str('edit')},current.object.revision,ctx)));
  // DAT-359: while another type loads (the transaction remains open), open the view and edit this type does not wait.
  const other=await w.dataset(A,'wb-other');
  await w.rule(A,{policyId:'wb-other-read',subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id:other},operations:['read'],allowedColumns:['id']});
  await w.rule(A,{policyId:'wb-other-type',subject:{kind:'human',id:'modeler'},resource:{kind:'object-type',id:'wbOther'},operations:['create','read','write'],allowedColumns:['id']});
  const loaded=await w.commit(A,other,{expected:null,next:'wbo1',schema,rows:[[str('9')]]});
  await w.createType(A,{typeId:'wbOther',identifierProperty:'id',properties:[definition.properties[0]!],interfaces:[],relations:[],projection:{dataset:loaded.outputs[0]!.resource,strategy:'materialized'}},'wb-other-create');
  await w.run(A,async loading=>{
   await w.ontology.projectType(loading,WS,'wbOther',ctx);
   await w.run(A,async s=>{
    await s.query("SET LOCAL lock_timeout='2s'");
    assert.equal(await w.ontology.objectViewWritable(s,modeler(),'wbItem',ctx),true);
    const now=unwrap(await w.ontology.getObject(s,modeler(),'wbItem:1',ctx));
    unwrap(await w.ontology.writeOperational(s,modeler(),'wbItem:1',{note:str('edit')},now.object.revision,ctx));
   });
  });
  const pending=unwrap(await w.run(A,s=>w.ontology.getWritebackStatus(s,modeler(),'wbItem',ctx)));assert.equal(pending.state,'pending');assert.ok(pending.editSequence>pending.publishedSequence);
  assert.ok(await w.run(A,s=>w.ontology.getWritebackStatus(s,human('other'),'wbItem',ctx)) instanceof Denied);
  assert.ok(await w.run(A,s=>w.ontology.authorizeActionEdits(s,human('other'),[{kind:'deleteObject',typeId:'wbItem',objectId:'wbItem:1',properties:{},entry:0,rule:0}],ctx)) instanceof Denied);
  assert.ok(await w.run(A,s=>w.ontology.authorizeActionEdits(s,modeler(),[{kind:'deleteObject',typeId:'wbItem',objectId:'wbItem:missing',properties:{},entry:0,rule:0}],ctx)) instanceof Denied);
  await assert.rejects(w.run(A,s=>w.ontology.authorizeActionEdits(s,modeler(),[{kind:'deleteObject',typeId:'wbItem',objectId:'wbItem:1',properties:{},entry:0,rule:0}],ctx)),{code:'capability_unsupported'});
  const staged:Array<{runId:string;attemptId:string;rows:unknown}> = [];
  let secondEdit=false, crash=true;
  const publish=w.publisher.publish.bind(w.publisher);
  w.publisher.publish=async request=>{const result=await publish(request);if(crash){crash=false;throw new Error('crash after physical publish');}return result;};
  const worker=createWritebackWorker({db:w.app,catalog:w.catalog,stage:async req=>{
   staged.push({runId:req.runId,attemptId:req.attemptId,rows:await rowsOf(req)});
   if(!secondEdit){secondEdit=true;const row=unwrap(await w.run(A,s=>w.ontology.getObject(s,modeler(),'wbItem:1',ctx)));unwrap(await w.run(A,s=>w.ontology.writeOperational(s,modeler(),'wbItem:1',{note:str('later')},row.object.revision,ctx)));}
   return {ok:true,metadataDigest:digestOf('a')};
  },tenants:async()=>[A],workerId:'wb-test'});
  await worker.sweep();
  const failed=unwrap(await w.run(A,s=>w.ontology.getWritebackStatus(s,modeler(),'wbItem',ctx)));assert.equal(failed.state,'failed');assert.equal(failed.publishedSequence,0);
  const beforeRetry=await w.run(A,s=>s.query<{run_id:string;attempt_id:string;stage_attempt_id:string;payload_digest:string}>('SELECT run_id,attempt_id,stage_attempt_id,payload_digest FROM ontologia.writeback_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3',[A,WS,'wbItem']));
  await worker.sweep();
  const published=unwrap(await w.run(A,s=>w.ontology.getWritebackStatus(s,modeler(),'wbItem',ctx)));assert.equal(published.state,'published');assert.equal(published.publishedSequence,published.editSequence);
  const firstAttempt=beforeRetry.rows[0]!;assert.equal(firstAttempt.run_id,staged[0]!.runId);assert.equal(firstAttempt.stage_attempt_id,staged[0]!.attemptId);
  // The repetition confirms the file that was already ready: the edition made during preparation only comes out in the next attempt.
  assert.equal(staged.length,2);assert.match(JSON.stringify(staged[0]!.rows),/edit/);assert.doesNotMatch(JSON.stringify(staged[0]!.rows),/later/);assert.match(JSON.stringify(staged[1]!.rows),/later/);
  const attempts=await w.run(A,s=>s.query<{run_id:string;attempt_id:string;payload_digest:string;state:string}>('SELECT run_id,attempt_id,payload_digest,state FROM ontologia.writeback_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 ORDER BY through_sequence',[A,WS,'wbItem']));
  // Each publication warns those who read the table: without the event, a type about it does not load (DAT-354).
  const announced=await w.run(A,s=>s.query<{v:number}>("SELECT aggregate_version AS v FROM fundacao.outbox WHERE tenant_id=$1 AND event_type='dataset.snapshot_committed' AND payload->>'runId'=ANY($2::text[]) ORDER BY sequence",[A,attempts.rows.map(a=>a.run_id)]));
  assert.deepEqual(announced.rows.map(e=>e.v),[1,2]);
  // One line per object in the table is not editing people; and writing back does not shut down.
  const dependents=await w.run(A,async s=>ontologyKeyDependents(s,WS,(await loadType(s,WS,'wbItem'))!));
  assert.throws(()=>assertNoKeyDependents('wbItem',dependents),(e:{extras?:{message?:string}})=>/writes its edits back to a table/.test(e.extras?.message??''));
  assert.equal(attempts.rows.length,2);assert.ok(attempts.rows.every(a=>a.state==='published'));assert.equal(attempts.rows[0]!.payload_digest,firstAttempt.payload_digest);assert.notEqual(attempts.rows[0]!.payload_digest,attempts.rows[1]!.payload_digest);
  assert.equal(w.publisher.calls.filter(call=>call.runId===firstAttempt.run_id).length,2);
  const live=unwrap(await w.run(A,s=>w.ontology.getObject(s,modeler(),'wbItem:1',ctx)));
  unwrap(await w.run(A,s=>w.ontology.writeOperational(s,modeler(),'wbItem:1',{note:str('fenced')},live.object.revision,ctx)));
  let clock=Date.now();let entered!:()=>void, release!:()=>void;
  const started=new Promise<void>(r=>{entered=r;}), gate=new Promise<void>(r=>{release=r;});
  const stageIds:string[]=[];
  const common={db:w.app,catalog:w.catalog,tenants:async()=>[A],now:()=>new Date(clock)};
  const slow=createWritebackWorker({...common,workerId:'slow',stage:async req=>{stageIds.push(req.attemptId);await rowsOf(req);entered();await gate;return {ok:true,metadataDigest:digestOf('b')};}});
  const fast=createWritebackWorker({...common,workerId:'fast',stage:async req=>{stageIds.push(req.attemptId);await rowsOf(req);return {ok:true,metadataDigest:digestOf('b')};}});
  const slowRun=slow.sweep();await started;clock+=121000;await fast.sweep();release();await slowRun;
  assert.equal(stageIds.length,2);assert.notEqual(stageIds[0],stageIds[1]);
  const fencedAttempt=await w.run(A,s=>s.query<{stage_attempt_id:string;stage_fence:string;state:string}>('SELECT stage_attempt_id,stage_fence,state FROM ontologia.writeback_attempts WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 ORDER BY through_sequence DESC LIMIT 1',[A,WS,'wbItem']));
  assert.equal(fencedAttempt.rows[0]!.stage_attempt_id,stageIds[1]);assert.equal(fencedAttempt.rows[0]!.stage_fence,'2');assert.equal(fencedAttempt.rows[0]!.state,'published');
  assert.equal(w.publisher.calls.filter(call=>stageIds.includes(call.attemptId)).length,1);
  assert.equal(unwrap(await w.run(A,s=>w.ontology.getWritebackStatus(s,modeler(),'wbItem',ctx))).state,'published');
  await w.commit(A,source,{expected:'wbs1',next:'wbs2',schema,rows:[]});await w.run(A,s=>w.ontology.projectType(s,WS,'wbItem',ctx));
  const entries=await w.run(A,s=>s.query<{operation:string}>('SELECT operation FROM ontologia.writeback_entries WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3',[A,WS,'wbItem']));assert.equal(entries.rows[0]?.operation,'delete');
  await worker.sweep();assert.equal(unwrap(await w.run(A,s=>w.ontology.getWritebackStatus(s,modeler(),'wbItem',ctx))).state,'published');
  const evolved={...definition,properties:[...definition.properties,{column:{name:'note2',type:'string' as const,nullable:true},owner:'operational' as const,derivation:null}],projection:{...definition.projection,writeback:{dataset:configured.projection.writeback!,mode:'latest-overlay' as const}}};
  unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'wbItem',evolved,2,'wb-add-property',ctx)));
  const events=await w.run(A,s=>w.ontology.projectPending(s,{requestId:'wb-type-event',limit:1000}));assert.equal(events.failed.length,0);assert.ok(events.processed.some(item=>item.typeId==='wbItem'));
  const destination=configured.projection.writeback!;
  w.publisher.seed(destination,'external-snapshot',digestOf('e'));
  await w.commit(A,source,{expected:'wbs2',next:'wbs3',schema,rows:[[str('1')]]});await w.run(A,s=>w.ontology.projectType(s,WS,'wbItem',ctx));
  const updatedOverlay=await w.run(A,s=>s.query<{properties:Record<string,unknown>}>('SELECT properties FROM ontologia.writeback_entries WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3',[A,WS,'wbItem']));assert.deepEqual(updatedOverlay.rows[0]!.properties.note2,{type:'null',value:null});
  await worker.sweep();
  const conflict=unwrap(await w.run(A,s=>w.ontology.getWritebackStatus(s,modeler(),'wbItem',ctx)));assert.equal(conflict.state,'failed');assert.equal(conflict.error,'snapshot_conflict');assert.equal(w.publisher.current(destination),'external-snapshot');
 }finally{await w.close();}
});
