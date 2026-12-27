// C-C contract and privacy border: Real PostgreSQL, physical port controlled.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCatalogService,catalogMetadataTarget,unwrap,PublisherUnavailable } from '../../src/index.ts';
import { createObjectMetadataService } from '@datacube/policy';
import type { SnapshotRef } from '@datacube/contracts-ts';
import { A,WS,buildWorld,ctx,human,refusalOf } from './world.ts';

test('C-C: identidade/autoria survive evolution; physical metadata require current reading',async()=>{
 const w=await buildWorld(),owner=human('admin',A,['admins']),reader=human('reader'),name={catalog:'workspace',schema:'default',table:'details'};
 try{
  const first=await w.asset(A,'dataset','Detalhes');await w.commit(A,first.ref.id,{expected:null,next:'details1'});
  await w.run(A,async s=>{await w.catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,requestId:ctx.requestId});await w.catalog.registerTable(s,WS,{...name,datasetId:first.ref.id,createdBy:'admin',now:w.clock.current});});
  const snapshots:SnapshotRef[]=[];let revoke=false,expire=false,unavailable=false;
  const catalog=createCatalogService({cursorKey:w.cursorKey,policy:{versionKey:w.policyKey},tableDetails:{async describe(snapshot){
   snapshots.push(snapshot);
   if(revoke)await w.rule(A,{policyId:'details-reader',subject:{kind:'human',id:'reader'},resource:{kind:'dataset',id:first.ref.id},operations:['read'],allowedColumns:['id']});
   // Timetable of the maturity-controlled database in fixture: same contagem/epoch of policies.
   if(expire)await w.testDb.admin.query("UPDATE fundacao.policies SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND policy_id='details-expiring'",[A]);
   if(unavailable)throw new PublisherUnavailable('indisponível');
   return {storageLocation:'s3://datacube/verified',properties:{'write.format.default':'parquet'}};
  }}});
  const initial=unwrap(await w.run(A,s=>catalog.getTable(s,owner,name,ctx)));assert.equal(snapshots.length,0);
  assert.match(initial.tableId!,/^tbl:/);assert.equal(initial.createdBy,'admin');assert.equal(initial.updatedBy,'svc-writer');
  const physical=unwrap(await w.run(A,s=>catalog.getTable(s,owner,name,{...ctx,includeStorageDetails:true})));
  assert.equal(physical.storageLocation,'s3://datacube/verified');assert.deepEqual(snapshots[0],physical.snapshot);
  assert.equal(physical.physicalMetadataStatus,'available');
  // Without SELECT, the physical door is not even checked.
  await w.rule(A,{policyId:'details-reader',subject:{kind:'human',id:'reader'},resource:{kind:'dataset',id:first.ref.id},operations:['read_metadata']});
  assert.equal((await refusalOf(w.run(A,s=>catalog.getTable(s,reader,name,{...ctx,includeStorageDetails:true})))).status,404);assert.equal(snapshots.length,1);
  await w.rule(A,{policyId:'details-reader',subject:{kind:'human',id:'reader'},resource:{kind:'dataset',id:first.ref.id},operations:['read','write','apply_tag'],allowedColumns:['id','region','amount','secret']});
  for(const [kind,id,operation] of [['catalog','workspace','use_catalog'],['schema','workspace.default','use_schema']] as const)await w.rule(A,{policyId:'details-use-'+kind,subject:{kind:'human',id:'reader'},resource:{kind,id},operations:[operation!]});
  w.clock.current=new Date(Date.now()+1000);
  const edited=unwrap(await w.run(A,s=>w.catalog.updateTableMetadata(s,reader,name,{description:'Por outro operador'},1,'details-edit',ctx)));
  assert.equal(edited.updatedBy,'reader');assert.equal(edited.tableId,initial.tableId);
  const tags=createObjectMetadataService({versionKey:w.policyKey,now:()=>w.clock.current},catalogMetadataTarget);
  await w.run(A,s=>tags.put(s,reader,'tags','dataset',first.ref.id,{tags:[{key:'details'}]},1,'details-tags',ctx));
  const tagged=unwrap(await w.run(A,s=>catalog.getTable(s,owner,name,ctx)));assert.equal(tagged.updatedBy,'reader');assert.equal(tagged.updatedAt,w.clock.current.toISOString());
  unavailable=true;
  const degraded=unwrap(await w.run(A,s=>catalog.getTable(s,owner,name,{...ctx,includeStorageDetails:true})));
  assert.equal(degraded.physicalMetadataStatus,'unavailable');assert.equal(degraded.storageLocation,null);assert.equal(degraded.properties,null);assert.equal(degraded.tableId,initial.tableId);
  revoke=true;assert.equal((await refusalOf(w.run(A,s=>catalog.getTable(s,reader,name,{...ctx,includeStorageDetails:true})))).status,404);revoke=false;unavailable=false;
  await w.rule(A,{policyId:'details-expiring',subject:{kind:'human',id:'reader'},resource:{kind:'dataset',id:first.ref.id},operations:['read'],allowedColumns:['secret'],expiresAt:new Date(Date.now()+60000)});
  assert.ok(unwrap(await w.run(A,s=>catalog.getTable(s,reader,name,ctx))).columns.some(c=>c.name==='secret'));
  expire=true;const expired=unwrap(await w.run(A,s=>catalog.getTable(s,reader,name,{...ctx,includeStorageDetails:true})));expire=false;
  assert.deepEqual(expired.columns.map(c=>c.name),['id']);
  const next=await w.asset(A,'dataset','Geração seguinte');await w.commit(A,next.ref.id,{expected:null,next:'details2'});
  await w.run(A,s=>w.catalog.moveTable(s,WS,first.ref.id,next.ref.id,{actor:owner.principal,requestId:ctx.requestId}));
  const moved=unwrap(await w.run(A,s=>catalog.getTable(s,owner,name,ctx)));
  assert.equal(moved.tableId,initial.tableId);assert.equal(moved.createdAt,initial.createdAt);assert.equal(moved.createdBy,initial.createdBy);assert.equal(moved.dataset.id,next.ref.id);
  assert.equal(moved.updatedBy,'admin');assert.equal(moved.updatedAt,w.clock.current.toISOString());
 }finally{await w.close();}
});
