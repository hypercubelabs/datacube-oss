import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { createObjectMetadataService } from '@datacube/policy';
import { createVolumesService,retireNamespaceVolumes,reindexNamespaceVolumes } from '@datacube/volumes';
import type { S3Client } from '@datacube/storage';
import { createCatalogService,catalogMetadataTarget,unwrap,purgeExpiredDroppedTables,drainTableCleanup } from '../../src/index.ts';
import { A,B,WS,buildWorld,ctx,human,refusalOf } from './world.ts';

test('S3 namespace preserves identity and governance on rename, supports atomic force and prevents access inheritance on name reuse',async()=>{
 const w=await buildWorld(),owner=human('admin',A,['admins']),bob=human('bob');
 const options={cursorKey:w.cursorKey,policy:{versionKey:w.policyKey},publisher:w.publisher};
 const cat=createCatalogService({...options,namespaceVolumes:{retire:retireNamespaceVolumes,reindex:reindexNamespaceVolumes}});
 try{
  for(const kind of ['catalog','schema'])await w.rule(A,{policyId:'owner-'+kind,subject:{kind:'human',id:'admin'},resource:{kind},operations:['create','read','write','create_volume']});
  unwrap(await w.run(A,s=>cat.createCatalog(s,owner,{name:'sales'},'catalog',ctx)));
  unwrap(await w.run(A,s=>cat.createSchema(s,owner,'sales',{name:'orders'},'schema',ctx)));
  const asset=await w.asset(A,'dataset','Pedidos');await w.commit(A,asset.ref.id,{expected:null,next:'snap1'});
  await w.run(A,s=>cat.registerTable(s,WS,{catalog:'sales',schema:'orders',table:'orders',datasetId:asset.ref.id,createdBy:'admin',now:w.clock.current}));
  await w.run(A,s=>cat.updateColumnMetadata(s,owner,{catalog:'sales',schema:'orders',table:'orders'},'id',{comment:'Identificador',tags:[]},1,'column',ctx));
  const tags=createObjectMetadataService(options.policy,catalogMetadataTarget);
  await w.run(A,s=>tags.put(s,owner,'tags','schema','sales.orders',{tags:[{key:'domain',value:'sales'}]},1,'tag',ctx));
  for(const kind of ['catalog','schema'])await w.rule(A,{policyId:'bob-'+kind,subject:{kind:'human',id:'bob'},resource:{kind,id:kind==='catalog'?'sales':'sales.orders'},operations:['read','write']});
  assert.equal((await refusalOf(w.run(A,s=>cat.updateSchemaMetadata(s,bob,'sales','orders',{name:'stolen'},1,'denied-rename',ctx)))).status,403);
  assert.equal((await refusalOf(w.run(A,s=>cat.deleteNamespace(s,bob,{catalog:'sales',schema:'orders'},1,'denied-delete',true,ctx)))).status,403);
  await w.run(A,s=>s.query("INSERT INTO fundacao.user_activity(tenant_id,workspace_id,subject_id,activity,resource_kind,resource_id) VALUES($1,$2,'admin','favorite','schema','sales.orders')",[A,WS]));
  const renamed=unwrap(await w.run(A,s=>cat.updateCatalogMetadata(s,owner,'sales',{name:'renamed'},1,'rename',ctx)));
  assert.equal(renamed.name,'renamed');assert.equal(renamed.ref.id,'renamed');assert.equal(renamed.metadataRevision,2);assert.ok(renamed.warnings?.length);
  assert.deepEqual(unwrap(await w.run(A,s=>cat.updateCatalogMetadata(s,owner,'sales',{name:'renamed'},1,'rename',ctx))),renamed);
  const table=unwrap(await w.run(A,s=>cat.getTable(s,owner,{catalog:'renamed',schema:'orders',table:'orders'},ctx)));
  assert.equal(table.dataset.id,asset.ref.id);assert.equal(table.columnMetadata?.[0]?.comment,'Identificador');
  assert.equal((await w.run(A,s=>tags.get<{tags:Array<{key:string;value?:string}>}>(s,owner,'tags','schema','renamed.orders',{tags:[]},ctx))).tags[0]?.key,'domain');
  assert.equal((await w.run(A,s=>s.query("SELECT 1 FROM fundacao.user_activity WHERE resource_id='renamed.orders'"))).rowCount,1);
  assert.equal((await w.run(A,s=>s.query("SELECT 1 FROM fundacao.search_index WHERE resource_kind='table' AND resource_id='sales.orders.orders'"))).rowCount,0);
  assert.equal((await w.run(A,s=>s.query("SELECT 1 FROM dados.lineage WHERE dataset_id=$1 AND inputs='[]' AND outputs='[]' AND columns='[]' AND completeness='unknown'",[asset.ref.id]))).rowCount,1);
  assert.equal(unwrap(await w.run(A,s=>cat.getCatalogMetadata(s,bob,'renamed',ctx))).name,'renamed');
  unwrap(await w.run(A,s=>cat.createCatalog(s,owner,{name:'sales'},'reuse-old',ctx)));
  assert.equal((await refusalOf(w.run(A,s=>cat.getCatalogMetadata(s,bob,'sales',ctx)))).status,404);
  const schema=unwrap(await w.run(A,s=>cat.updateSchemaMetadata(s,owner,'renamed','orders',{name:'current'},1,'rename-schema',ctx)));assert.equal(schema.name,'current');
  const live={catalog:'renamed',schema:'current',table:'orders'};
  assert.equal((await refusalOf(w.run(A,s=>cat.deleteNamespace(s,owner,{catalog:'renamed'},2,'nonempty',false,ctx)))).status,409);
  // Even after removing a child, a failure in the owner Volumes reverses the entire batch.
  const broken=createCatalogService({...options,namespaceVolumes:{reindex:reindexNamespaceVolumes,retire:async()=>{throw new Refusal(503,'dependency_unavailable');}}});
  assert.equal((await refusalOf(w.run(A,s=>broken.deleteNamespace(s,owner,{catalog:'renamed'},2,'rollback',true,ctx)))).status,503);
  assert.equal(unwrap(await w.run(A,s=>cat.getTable(s,owner,live,ctx))).dataset.id,asset.ref.id);
  let fail=true;const deleted:string[]=[];
  const volumes=createVolumesService({catalog:cat,policy:options.policy,s3:{async deleteObject(key:string){if(fail)throw Error('offline');deleted.push(key);}} as unknown as S3Client});
  const volume=unwrap(await w.run(A,s=>volumes.create(s,owner,'renamed','current',{name:'files'},{...ctx,key:'volume'})));
  // Fixture only on disposable PG: a confirmed physical object awaits exclusion.
  await w.run(A,s=>s.query("INSERT INTO dados.volume_entries(tenant_id,workspace_id,volume_id,path,entry_kind,object_key,size_bytes,sha256) VALUES($1,$2,$3,'file.csv','file','test/object',1,$4)",[A,WS,volume.ref.id,'a'.repeat(64)]));
  const result=unwrap(await w.run(A,s=>cat.deleteNamespace(s,owner,{catalog:'renamed'},2,'force',true,ctx)));assert.deepEqual(result.volumeIds,[volume.ref.id]);
  assert.deepEqual(unwrap(await w.run(A,s=>cat.deleteNamespace(s,owner,{catalog:'renamed'},2,'force',true,ctx))),result);
  assert.equal((await w.run(A,s=>s.query('SELECT catalog_name,schema_name FROM dados.volumes WHERE volume_id=$1',[volume.ref.id]))).rows[0]?.catalog_name,null);
  await assert.rejects(w.run(A,s=>volumes.drainCleanup(s,WS,volume.ref.id)),/offline/);assert.equal((await w.run(A,s=>s.query('SELECT 1 FROM dados.volume_cleanup'))).rowCount,1);
  fail=false;await w.run(A,s=>volumes.drainCleanup(s,WS,volume.ref.id));assert.deepEqual(deleted,['test/object']);assert.equal((await w.run(A,s=>s.query('SELECT 1 FROM dados.volume_cleanup'))).rowCount,0);
  assert.equal((await w.run(B,s=>s.query('SELECT 1 FROM dados.dropped_tables'))).rowCount,0);
  unwrap(await w.run(A,s=>cat.createCatalog(s,owner,{name:'renamed'},'recreate',ctx)));
  unwrap(await w.run(A,s=>cat.createSchema(s,owner,'renamed',{name:'current'},'recreate-schema',ctx)));
  assert.equal((await refusalOf(w.run(A,s=>cat.restoreDroppedTable(s,owner,asset.ref.id,ctx)))).status,404);
  assert.deepEqual((await w.run(A,s=>cat.listDroppedTables(s,owner,{},ctx))).items,[]);
  assert.equal((await refusalOf(w.run(A,s=>cat.getCatalogMetadata(s,bob,'renamed',ctx)))).status,404);
  const later=new Date(Date.now()+31*86400000);
  assert.deepEqual(await w.run(A,s=>purgeExpiredDroppedTables(s,WS,{principal:owner.principal,requestId:ctx.requestId},later)),[asset.ref.id]);
  const physicallyRemoved:string[]=[];
  assert.deepEqual(await w.run(A,s=>drainTableCleanup(s,WS,{async dropTable(d){physicallyRemoved.push(d.id);},async purgeFiles(){return 1;}},later)),[asset.ref.id]);
  assert.deepEqual(physicallyRemoved,[asset.ref.id]);
 }finally{await w.close();}
});

test('S3 namespace: raising children and DELETE use the same lock before enumerating',async()=>{
 const w=await buildWorld(),owner=human('admin',A,['admins']);
 const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),attempted=Promise.withResolvers<void>();
 try{
  for(const kind of ['catalog','schema'])await w.rule(A,{policyId:'create-'+kind,subject:{kind:'human',id:'admin'},resource:{kind},operations:['create','read','write']});
  unwrap(await w.run(A,s=>w.catalog.createCatalog(s,owner,{name:'concurrent'},'parent',ctx)));
  const creating=w.run(A,async s=>{const result=await w.catalog.createSchema(s,owner,'concurrent',{name:'child'},'child',ctx);entered.resolve();await release.promise;return result;});creating.catch(entered.reject);
  await entered.promise;
  const deleting=w.run(A,s=>{
   const observed=new Proxy(s,{get(target,property){if(property==='query')return(sql:string,values?:unknown[])=>{if(sql.includes('pg_advisory_xact_lock')&&String(values?.[0]).endsWith('metastore'))attempted.resolve();return target.query(sql,values);};return Reflect.get(target,property);}});
   return w.catalog.deleteNamespace(observed,owner,{catalog:'concurrent'},1,'delete',false,ctx);
  });deleting.catch(attempted.reject);
  try{await attempted.promise;}finally{release.resolve();}
  unwrap(await creating);assert.equal((await refusalOf(deleting)).status,409);
  unwrap(await w.run(A,s=>w.catalog.getSchemaMetadata(s,owner,'concurrent','child',ctx)));
 }finally{release.resolve();await w.close();}
});
