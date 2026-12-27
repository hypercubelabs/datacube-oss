import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { createObjectMetadataService } from '@datacube/policy';
import { catalogMetadataTarget,unwrap } from '../../src/index.ts';
import { certificationKey } from '../../src/certification.ts';
import { A,WS,buildWorld,ctx,human,refusalOf } from './world.ts';

test('S3 certification: ASSIGN independent of owner, system tag, CAS, replay and projections',async()=>{
 const w=await buildWorld(),owner=human('admin',A,['admins']),name={catalog:'workspace',schema:'default',table:'certification'};
 const tags=createObjectMetadataService({versionKey:w.policyKey},catalogMetadataTarget);
 try{
  const asset=await w.asset(A,'dataset','Certificação');await w.commit(A,asset.ref.id,{expected:null,next:'cert1'});
  await w.run(A,async s=>{await w.catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,requestId:ctx.requestId});await w.catalog.registerTable(s,WS,{...name,datasetId:asset.ref.id,createdBy:'admin',now:w.clock.current});});
  for(const [kind,id] of [['catalog','workspace'],['schema','workspace.default']])await w.rule(A,{policyId:'owner-'+kind,subject:{kind:'human',id:'admin'},resource:{kind:kind!,id:id!},operations:['read','write']});
  assert.equal((await refusalOf(w.run(A,s=>w.catalog.updateTableMetadata(s,owner,name,{certification:'certified'},1,'no-assign',ctx)))).status,403);
  assert.equal(unwrap(await w.run(A,s=>w.catalog.getTable(s,owner,name,ctx))).metadataRevision,1);
  await w.rule(A,{policyId:'certification-assign',subject:{kind:'human',id:'admin'},resource:{kind:'governed_tag',id:digest(certificationKey).slice(7)},operations:['assign']});
  const body={certification:'certified'},saved=unwrap(await w.run(A,s=>w.catalog.updateTableMetadata(s,owner,name,body,1,'certify',ctx)));
  assert.equal(saved.certification,'certified');assert.equal(saved.metadataRevision,2);assert.deepEqual(saved.tags,[]);
  assert.deepEqual(unwrap(await w.run(A,s=>w.catalog.updateTableMetadata(s,owner,name,body,1,'certify',ctx))),saved);
  const document=await w.run(A,s=>tags.get(s,owner,'tags','dataset',asset.ref.id,{tags:[]},ctx));assert.deepEqual(document.tags,[{key:certificationKey,value:'certified'}]);
  const list=unwrap(await w.run(A,s=>w.catalog.listTables(s,owner,'workspace','default',{},ctx)));assert.equal(list.items[0]!.certification,'certified');
  assert.equal((await refusalOf(w.run(A,s=>w.catalog.updateTableMetadata(s,owner,name,{certification:null},1,'stale',ctx)))).status,409);
  const removed=unwrap(await w.run(A,s=>w.catalog.updateTableMetadata(s,owner,name,{certification:null},2,'uncertify',ctx)));assert.equal(removed.certification,null);assert.equal(removed.metadataRevision,3);
  const c=unwrap(await w.run(A,s=>w.catalog.updateCatalogMetadata(s,owner,'workspace',{certification:'deprecated'},1,'catalog-cert',ctx)));assert.equal(c.certification,'deprecated');
  assert.equal((await w.run(A,s=>w.catalog.listCatalogs(s,owner,{},ctx))).items[0]!.certification,'deprecated');
  const sc=unwrap(await w.run(A,s=>w.catalog.updateSchemaMetadata(s,owner,'workspace','default',{certification:'certified'},1,'schema-cert',ctx)));assert.equal(sc.certification,'certified');
  assert.equal(unwrap(await w.run(A,s=>w.catalog.listSchemas(s,owner,'workspace',{},ctx))).items[0]!.certification,'certified');
 }finally{await w.close();}
});
