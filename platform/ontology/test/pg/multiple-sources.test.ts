import test from 'node:test';
import assert from 'node:assert/strict';
import {registerRowFilter} from '@datacube/catalog';
import {Denied,unwrap} from '../../src/index.ts';
import {A,B,WS,buildWorld,ctx,modeler,human,principal,str} from './world.ts';
import type {LogicalSchema,ObjectTypeRequest} from '@datacube/contracts-ts';

test('sources by union preserve identity and editing when moving key, refuse duplicates and invalidate cursor',async()=>{
 const w=await buildWorld();
 try{
  const one=await w.dataset(A,'multi-source-one'),two=await w.dataset(A,'multi-source-two');
  const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'string',nullable:false},{name:'name',type:'string',nullable:false}]};
  for(const id of [one,two])await w.rule(A,{policyId:`read-${id}`,subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id},operations:['read'],allowedColumns:['id','name']});
  const a=await w.commit(A,one,{expected:null,next:'a1',schema,rows:[[str('1'),str('A')],[str('2'),str('B')]]});
  const b=await w.commit(A,two,{expected:null,next:'b1',schema,rows:[[str('3'),str('C')]]});
  const request:ObjectTypeRequest={typeId:'multiItem',identifierProperty:'id',properties:[...schema.columns.map(column=>({column,owner:'source' as const,derivation:null})),{column:{name:'note',type:'string',nullable:true},owner:'operational',derivation:null}],interfaces:[],relations:[],projection:{dataset:a.outputs[0]!.resource,sources:[a.outputs[0]!.resource,b.outputs[0]!.resource],strategy:'materialized'}};
  await w.rule(A,{policyId:'multi-modeler',subject:{kind:'human',id:'modeler'},resource:{kind:'object-type',id:'multiItem'},operations:['create','read','write'],allowedColumns:['id','name','note']});
  unwrap(await w.run(A,s=>w.ontology.createType(s,modeler(),request,'multi-create',ctx)));
  await w.run(A,s=>w.ontology.projectType(s,WS,'multiItem',ctx));
  const read=(id:string)=>w.run(A,async s=>unwrap(await w.ontology.getObject(s,modeler(),`multiItem:${id}`,ctx)));
  const stable=await read('1');
  const moved=await read('2');assert.equal(moved.object.sourceSnapshot.resource.id,one);assert.equal((await read('3')).object.sourceSnapshot.resource.id,two);
  unwrap(await w.run(A,s=>w.ontology.writeOperational(s,modeler(),moved.object.objectId,{note:str('preserve')},moved.object.revision,ctx)));
  const query={type:{tenantId:A,workspaceId:WS,kind:'object-type',id:'multiItem',version:'current'},filters:[],select:['id','name','note'],orderBy:[{property:'id',direction:'asc'}],limit:1,cursor:null};
  const page=unwrap(await w.run(A,s=>w.ontology.queryObjects(s,modeler(),query,ctx)));assert.ok(page.page.nextCursor);
  await w.commit(A,one,{expected:'a1',next:'a2',schema,rows:[[str('1'),str('A')]]});
  await w.commit(A,two,{expected:'b1',next:'b2',schema,rows:[[str('2'),str('B')],[str('3'),str('C')]]});
  await assert.rejects(w.run(A,s=>w.ontology.queryObjects(s,modeler(),{...query,cursor:page.page.nextCursor},ctx)));
  await w.run(A,s=>w.ontology.projectDataset(s,WS,two,ctx));
  const stillStable=await read('1');assert.equal(stillStable.object.revision,stable.object.revision);assert.deepEqual(stillStable.object.sourceSnapshot,stable.object.sourceSnapshot);
  const after=await read('2');assert.equal(after.object.objectId,moved.object.objectId);assert.equal(after.object.sourceSnapshot.resource.id,two);assert.deepEqual(after.properties.note,str('preserve'));
  await w.commit(A,one,{expected:'a2',next:'a3',schema,rows:[[str('1'),str('A')],[str('2'),str('duplicate')]]});
  await assert.rejects(w.run(A,s=>w.ontology.projectType(s,WS,'multiItem',ctx)),{code:'duplicate_key'});
  const rolledBack=await read('2');assert.equal(rolledBack.state,'stale');assert.equal(after.state,'fresh');assert.deepEqual(rolledBack.object,after.object);assert.deepEqual(rolledBack.properties,after.properties);assert.equal(rolledBack.policyVersion,after.policyVersion);
  const bad=structuredClone(request);bad.projection.sources![1]!.tenantId=B;
  await assert.rejects(w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'multiItem',bad,1,'cross-scope',ctx)));
  assert.ok(await w.run(B,s=>w.ontology.getObject(s,human('modeler',B),'multiItem:2',ctx)) instanceof Denied);
  await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger (tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES ($1,$2,'dataset',$3,'administrative')",[A,WS,two]);
  const reduced=structuredClone(request);reduced.projection.sources=[reduced.projection.dataset];
  unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'multiItem',reduced,1,'remove-deleted-source',ctx)));
  await w.run(A,s=>w.ontology.projectType(s,WS,'multiItem',ctx));
  assert.equal((await read('1')).state,'fresh');
 }finally{await w.close();}
});

test('repeated keys between two sources are atomically refused and the failure is only visible to the complete reader',async()=>{
 const w=await buildWorld();
 try{
  const one=await w.dataset(A,'duplicate-source-one'),two=await w.dataset(A,'duplicate-source-two');
  const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'string',nullable:false},{name:'name',type:'string',nullable:false}]};
  const a=await w.commit(A,one,{expected:null,next:'a1',schema,rows:[[str('EX-I001'),str('one')],[str('EX-I002'),str('two')]]});
  const b=await w.commit(A,two,{expected:null,next:'b1',schema,rows:[[str('EX-I001'),str('again')],[str('EX-I002'),str('again')]]});
  for(const id of [one,two])await w.rule(A,{policyId:`duplicate-read-${id}`,subject:{kind:'human',id:'modeler'},resource:{kind:'dataset',id},operations:['read'],allowedColumns:['id','name']});
  const filter=(await w.run(A,s=>registerRowFilter(s,{actor:principal('system-installer',A,'service'),requestId:'duplicate-type-filter'},{column:'id',operator:'in',values:[str('EX-I001')]}))).digest;
  for(const id of [one,two])await w.rule(A,{policyId:`duplicate-filtered-source-${id}`,subject:{kind:'human',id:'filtered'},resource:{kind:'dataset',id},operations:['read'],allowedColumns:['id','name']});
  const request:ObjectTypeRequest={typeId:'duplicateItem',identifierProperty:'id',properties:schema.columns.map(column=>({column,owner:'source' as const,derivation:null})),interfaces:[],relations:[],projection:{dataset:a.outputs[0]!.resource,sources:[a.outputs[0]!.resource,b.outputs[0]!.resource],strategy:'materialized'}};
  await w.rule(A,{policyId:'duplicate-modeler',subject:{kind:'human',id:'modeler'},resource:{kind:'object-type',id:'duplicateItem'},operations:['create','read','write'],allowedColumns:['id','name']});
  await w.rule(A,{policyId:'duplicate-limited',subject:{kind:'human',id:'limited'},resource:{kind:'object-type',id:'duplicateItem'},operations:['read'],allowedColumns:['id']});
  await w.rule(A,{policyId:'duplicate-filtered',subject:{kind:'human',id:'filtered'},resource:{kind:'object-type',id:'duplicateItem'},operations:['read'],allowedColumns:['id','name'],rowFilterDigest:filter});
  unwrap(await w.run(A,s=>w.ontology.createType(s,modeler(),request,'duplicate-create',ctx)));
  const failed=await w.run(A,s=>w.ontology.projectPending(s,{requestId:'duplicate-pending'}));
  assert.deepEqual(failed.failed.map(item=>item.code),['duplicate_key']);
  assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM ontologia.objects WHERE tenant_id=$1 AND type_id='duplicateItem'",[A])).rows[0]!.n,0,'no source is published in part');
  const full=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'duplicateItem','current',ctx)));
  assert.deepEqual(full.projection.failure?.code,'duplicate_key'); assert.equal(full.projection.failure?.attempts,1);
  const limited=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,human('limited'),'duplicateItem','current',ctx)));
  assert.equal(limited.projection.failure,undefined,'who does not read full fonts and properties does not infer failure');
  const filtered=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,human('filtered'),'duplicateItem','current',ctx)));
  assert.equal(filtered.projection.failure,undefined,'line filter of type does not learn global failure');
  for(const id of [one,two])await w.rule(A,{policyId:`duplicate-editor-source-${id}`,subject:{kind:'human',id:'editor'},resource:{kind:'dataset',id},operations:['read'],allowedColumns:['id','name']});
  await w.rule(A,{policyId:'duplicate-editor-write',subject:{kind:'human',id:'editor'},resource:{kind:'object-type',id:'duplicateItem'},operations:['write'],allowedColumns:['id','name']});
  const saved=unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,human('editor'),'duplicateItem',{...request,displayName:'Duplicate items'},1,'duplicate-editor-save',ctx)));
  assert.equal(saved.projection.failure,undefined,'Save response does not expose global diagnosis to editor without reading');
  assert.deepEqual((await w.run(A,s=>w.ontology.projectPending(s,{requestId:'duplicate-version-two'}))).failed.map(item=>item.code),['duplicate_key']);
  assert.equal(unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'duplicateItem','current',ctx))).projection.failure?.code,'duplicate_key','new failure belongs to current version');
  assert.equal(unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'duplicateItem','v1',ctx))).projection.failure,undefined,'history does not receive current failure');
  await w.commit(A,two,{expected:'b1',next:'b2',schema,rows:[[str('EX-I003'),str('three')]]});
  w.clock.current=new Date(w.clock.current.getTime()+61_000);
  assert.equal((await w.run(A,s=>w.ontology.projectPending(s,{requestId:'duplicate-recovered'}))).failed.length,0);
  assert.equal(unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'duplicateItem','current',ctx))).projection.failure,undefined,'success cleans the current failure');
 }finally{await w.close();}
});
