import test from 'node:test';
import assert from 'node:assert/strict';
import {Denied,ProjectionError,unwrap} from '../../src/index.ts';
import {A,B,WS,buildWorld,ctx,modeler,human,str,int,nul} from './world.ts';
import type {LogicalSchema,ObjectTypeRequest,TypedValue} from '@datacube/contracts-ts';
const ts=(value:string):TypedValue=>({type:'timestamp',value,timezone:'UTC'});
test('object-designed series: microseconds, ACL, cursor and atomic exchange',async()=>{
 const w=await buildWorld();
 try{
  const objects=await w.dataset(A,'ts-units'),series=await w.dataset(A,'ts-climate');
  const objectSchema:LogicalSchema={schemaVersion:'v1',columns:[{name:'unit_id',type:'string',nullable:false},{name:'sensor_id',type:'string',nullable:true}]};
  const seriesSchema:LogicalSchema={schemaVersion:'v1',columns:[{name:'unit_id',type:'string',nullable:false},{name:'observed_at',type:'timestamp',nullable:false,timezone:'UTC'},{name:'humidity',type:'integer',nullable:false}]};
  for(const [id,cols] of [[objects,['unit_id','sensor_id']],[series,['unit_id','observed_at','humidity']]] as const){
   await w.rule(A,{policyId:`ts-reader-${id}`,subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id},operations:['read'],allowedColumns:[...cols]});
   await w.rule(A,{policyId:`ts-writer-${id}`,subject:{kind:'service',id:'svc-writer'},resource:{kind:'dataset',id},operations:['read','write'],allowedColumns:[...cols]});
  }
  await w.rule(A,{policyId:'ts-unit-type',subject:{kind:'human',id:'modeler'},resource:{kind:'object-type',id:'unit'},operations:['create','read','write'],allowedColumns:['unit_id','sensor_id','humidity']});
  const objectSnapshot=await w.commit(A,objects,{expected:null,next:'unit1',schema:objectSchema,rows:[[str('EX-U03'),str('EX-U03')],[str('EX-U01'),nul]]});
  await w.commit(A,series,{expected:null,next:'climate1',schema:seriesSchema,rows:[[str('EX-U03'),ts('2026-10-29T09:00:00.000001Z'),int(72)],[str('EX-U03'),ts('2026-10-29T10:00:00.000002Z'),int(60)],[str('EX-U01'),ts('2026-10-29T09:00:00.000001Z'),int(12)]]});
  const def:ObjectTypeRequest={typeId:'unit',identifierProperty:'unit_id',properties:objectSchema.columns.map(column=>({column,owner:'source' as const,derivation:null})),interfaces:[],relations:[],projection:{dataset:objectSnapshot.outputs[0]!.resource,strategy:'materialized'},timeSeries:[{name:'humidity',seriesIdProperty:'sensor_id',dataset:{tenantId:A,workspaceId:WS,kind:'dataset',id:series,version:'current'},seriesIdColumn:'unit_id',timestampColumn:'observed_at',valueColumn:'humidity',valueType:{type:'integer'}}]};
  unwrap(await w.run(A,s=>w.ontology.createType(s,modeler(),def,'ts-create',ctx)));await w.run(A,s=>w.ontology.projectType(s,WS,'unit',ctx));
  const query={from:'2026-10-29T09:00:00Z',to:'2026-10-29T11:00:00Z',limit:1};
  const read=(body:unknown=query,who=modeler())=>w.run(A,s=>w.ontology.queryTimeSeries(s,who,'unit:EX-U03','humidity',body,ctx));
  await assert.rejects(read({...query,from:'2026-10-29T09:00:00.0000011Z'}),{status:400});
  assert.equal(unwrap(await read()).state,'never_projected');
  assert.deepEqual(await w.run(A,s=>w.ontology.projectTimeSeriesPending(s)),{processed:1,failed:0});
  const unassigned=unwrap(await w.run(A,s=>w.ontology.queryTimeSeries(s,modeler(),'unit:EX-U01','humidity',query,ctx)));assert.equal(unassigned.state,'unassigned');assert.deepEqual(unassigned.points,[]);
  const page=unwrap(await read());assert.equal(page.state,'fresh');assert.equal(page.points[0]!.timestamp,'2026-10-29T09:00:00.000001Z');assert.deepEqual(page.points[0]!.value,int(72));assert.ok(page.nextCursor);
  w.clock.current=new Date(w.clock.current.getTime()+1000);
  const page2=unwrap(await read({...query,cursor:page.nextCursor}));assert.equal(page2.points[0]!.timestamp,'2026-10-29T10:00:00.000002Z');
  assert.ok((await w.run(A,s=>s.query('SELECT 1 FROM ontologia.time_series_points'))).rowCount!>0);
  assert.equal((await w.run(B,s=>s.query('SELECT 1 FROM ontologia.time_series_points'))).rowCount,0);
  assert.ok(await read(query,human('other')) instanceof Denied);assert.ok(await w.run(B,s=>w.ontology.queryTimeSeries(s,human('modeler',B),'unit:EX-U03','humidity',query,ctx)) instanceof Denied);
  await w.commit(A,series,{expected:'climate1',next:'climate2',schema:seriesSchema,rows:[[str('EX-U03'),ts('2026-10-29T09:00:00.000001Z'),int(72)],[str('EX-U03'),ts('2026-10-29T10:00:00.000001+01:00'),int(55)]]});
  await assert.rejects(read({...query,cursor:page.nextCursor}));assert.deepEqual(await w.run(A,s=>w.ontology.projectTimeSeriesPending(s)),{processed:0,failed:1});
  const stale=unwrap(await read());assert.equal(stale.state,'stale');assert.equal(stale.error,'invalid_source');assert.equal(stale.points[0]!.value.value,'72');
  // Table above the limit: the reason comes to who opens the series, and the last generation remains there.
  w.clock.current=new Date(w.clock.current.getTime()+61000);w.reader.failNext(new ProjectionError('too_large'));
  assert.deepEqual(await w.run(A,s=>w.ontology.projectTimeSeriesPending(s)),{processed:0,failed:1});
  const over=unwrap(await read());assert.deepEqual([over.state,over.error,over.points[0]!.value.value],['stale','too_large','72']);
  await w.commit(A,series,{expected:'climate2',next:'climate3',schema:seriesSchema,rows:[]});
  w.clock.current=new Date(w.clock.current.getTime()+61000);
  assert.deepEqual(await w.run(A,s=>w.ontology.projectTimeSeriesPending(s)),{processed:1,failed:0});
  const empty=unwrap(await read());assert.equal(empty.state,'fresh');assert.equal(empty.error,undefined);assert.deepEqual(empty.points,[]);assert.equal(empty.sourceSnapshot?.snapshotId,'climate3');
  // Period with more points than the page: the abstract covers the entire period with real observations, and the peak continues there.
  const minute=(n:number)=>new Date(Date.UTC(2026,9,29,9)+n*60000).toISOString();
  await w.commit(A,series,{expected:'climate3',next:'climate4',schema:seriesSchema,rows:Array.from({length:500},(_,n)=>[str('EX-U03'),ts(minute(n)),int(n===333?999:n%7)])});
  assert.deepEqual(await w.run(A,s=>w.ontology.projectTimeSeriesPending(s)),{processed:1,failed:0});
  const day={from:'2026-10-29T00:00:00Z',to:'2026-10-30T00:00:00Z',overview:true};
  const summary=unwrap(await read({...day,limit:20})),at=summary.points.map(point=>Date.parse(point.timestamp));
  assert.equal(summary.sampledFrom,500);assert.equal(summary.nextCursor,null);assert.ok(summary.points.length>10&&summary.points.length<=20);
  assert.deepEqual([at[0],at.at(-1)],[Date.parse(minute(0)),Date.parse(minute(499))]);assert.deepEqual(at,[...at].sort((a,b)=>a-b));
  assert.deepEqual(summary.points.filter(point=>point.value.value==='999').map(point=>Date.parse(point.timestamp)),[Date.parse(minute(333))]);
  const whole=unwrap(await read({...day,limit:500}));assert.equal(whole.points.length,500);assert.equal(whole.sampledFrom,undefined);assert.equal(whole.nextCursor,null);
  await assert.rejects(read({...day,limit:3}),{status:400});
  const foreignRows=await w.run(B,s=>s.query('SELECT 1 FROM ontologia.time_series_points'));assert.equal(foreignRows.rowCount,0);
  const foreignState=await w.run(B,s=>s.query('SELECT 1 FROM ontologia.time_series_state'));assert.equal(foreignState.rowCount,0);
  await w.rule(A,{policyId:`ts-reader-${series}`,subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id:series},operations:['read'],allowedColumns:['unit_id','observed_at']});assert.ok(await read() instanceof Denied);
  const redacted=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'unit','current',ctx)));assert.deepEqual(redacted.timeSeries,[]);
  const without={...def,timeSeries:[]};assert.ok(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'unit',without,1,'ts-partial',ctx)) instanceof Denied);
  await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger(tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES($1,$2,'dataset',$3,'administrative')",[A,WS,series]);
  const removed=unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'unit',without,1,'ts-remove-deleted',ctx)));assert.equal(removed.ref.version,'v2');
  const changed=structuredClone(def);changed.timeSeries![0]!.seriesIdColumn='other_key';
  await assert.rejects(w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'unit',changed,2,'ts-recreate-different',ctx)),{status:400});
 }finally{await w.close();}
});
