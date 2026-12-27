import test from 'node:test';
import assert from 'node:assert/strict';
import { createObjectMetadataService } from '@datacube/policy';
import { Refusal } from '@datacube/contracts-ts';
import { catalogMetadataTarget, unwrap } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, human, refusalOf } from './world.ts';

test('S1: restricted column, legacy projections and new incarnation in the same name',async()=>{
  const w=await buildWorld(), owner=human('admin',A,['admins']), reader=human('reader');
  const tags=createObjectMetadataService({versionKey:w.policyKey},catalogMetadataTarget);
  const name={catalog:'workspace',schema:'default',table:'tags'};
  try {
    const first=await w.asset(A,'dataset','Tags originais');await w.commit(A,first.ref.id,{expected:null,next:'tags1'});
    await w.run(A,async s=>{await w.catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,requestId:ctx.requestId});await w.catalog.registerTable(s,WS,{...name,datasetId:first.ref.id,createdBy:'admin',now:w.clock.current});});
    const column='workspace.default.tags.secret';
    await w.run(A,s=>tags.put(s,owner,'tags','column',column,{tags:[{key:'sensitive',value:'salary'}]},1,'column-tags',ctx));
    const detail=unwrap(await w.run(A,s=>w.catalog.getTable(s,owner,name,ctx)));
    assert.deepEqual(detail.columnMetadata?.find(c=>c.name==='secret')?.tags,['sensitive']);
    await w.rule(A,{policyId:'reader',subject:{kind:'human',id:'reader'},resource:{kind:'dataset',id:first.ref.id},operations:['read'],allowedColumns:['id']});
    // Same HTTP default: refusal is released after COMMIT audit.
    const denied=await w.run(A,async s=>{try{return await tags.get(s,reader,'tags','column',column,{tags:[]},ctx);}catch(e){if(e instanceof Refusal)return e;throw e;}});
    assert.ok(denied instanceof Refusal);assert.equal(denied.status,404);
    assert.deepEqual(await w.run(A,s=>tags.keys(s,reader,'sensitive',ctx)),{items:[]});
    assert.ok((await w.run(A,s=>s.query("SELECT 1 FROM fundacao.audit WHERE subject_id='reader'"))).rowCount!>0);
    // The old column route writes in the same font and keeps the value of the keys kept.
    await w.run(A,s=>w.catalog.updateColumnMetadata(s,owner,name,'secret',{comment:'novo',tags:['sensitive','reviewed']},2,'legacy-column',ctx));
    const fromOld=await w.run(A,s=>tags.get(s,owner,'tags','column',column,{tags:[]},ctx)) as unknown as {tags:Array<{key:string;value?:string}>};
    assert.deepEqual(fromOld.tags,[{key:'sensitive',value:'salary'},{key:'reviewed'}]);
    const evolved=await w.asset(A,'dataset','Tags evoluídas');await w.commit(A,evolved.ref.id,{expected:null,next:'tags-evolution'});
    await w.run(A,s=>w.catalog.moveTable(s,WS,first.ref.id,evolved.ref.id,{actor:owner.principal,requestId:ctx.requestId}));
    assert.deepEqual((await w.run(A,s=>tags.get(s,owner,'tags','column',column,{tags:[]},ctx)) as unknown as {tags:object[]}).tags,fromOld.tags);
    await w.run(A,s=>w.catalog.dropTable(s,owner,name,detail.metadataRevision!,'drop-tags',ctx));
    const second=await w.asset(A,'dataset','Tags novas');await w.commit(A,second.ref.id,{expected:null,next:'tags2'});
    await w.run(A,s=>w.catalog.registerTable(s,WS,{...name,datasetId:second.ref.id,createdBy:'admin',now:w.clock.current}));
    assert.deepEqual(await w.run(A,s=>tags.get(s,owner,'tags','column',column,{tags:[]},ctx)),{tags:[],revision:1});
    const target=await w.run(A,s=>catalogMetadataTarget(s,WS,'column',column));
    assert.equal(target?.storageId,second.ref.id+'#secret');
    // A reader without APPLY TAG does not write, even if they read the column.
    await w.rule(A,{policyId:'reader',subject:{kind:'human',id:'reader'},resource:{kind:'dataset',id:second.ref.id},operations:['read','write'],allowedColumns:['secret']});
    assert.equal((await refusalOf(w.run(A,s=>tags.put(s,reader,'tags','column',column,{tags:[]},1,'without-apply',ctx)))).status,404);
  } finally {await w.close();}
});

test('S1: limit of a thousand column tags per table is serialized and refuses the following',async()=>{
  const w=await buildWorld(),owner=human('admin',A,['admins']);
  const service=createObjectMetadataService({versionKey:w.policyKey},catalogMetadataTarget);
  try {
    const asset=await w.asset(A,'dataset','Mil tags');
    await w.commit(A,asset.ref.id,{expected:null,next:'mil-tags',schema:{schemaVersion:'v1',columns:Array.from({length:21},(_,n)=>({name:'c'+n,type:'string',nullable:false}))}});
    await w.run(A,async s=>{await w.catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,requestId:ctx.requestId});await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'many_tags',datasetId:asset.ref.id,createdBy:'admin',now:w.clock.current});});
    const value={tags:Array.from({length:50},(_,n)=>({key:'key'+n}))};
    for(let n=0;n<20;n++)await w.run(A,s=>service.put(s,owner,'tags','column','workspace.default.many_tags.c'+n,value,1,'column-'+n,ctx));
    assert.equal((await refusalOf(w.run(A,s=>service.put(s,owner,'tags','column','workspace.default.many_tags.c20',value,1,'overflow',ctx)))).status,400);
    await w.run(A,s=>service.put(s,owner,'tags','column','workspace.default.many_tags.c0',{tags:[]},2,'reduce',ctx));
    await w.run(A,s=>service.put(s,owner,'tags','column','workspace.default.many_tags.c20',value,1,'fill',ctx));
    assert.equal((await w.run(A,s=>service.put(s,owner,'tags','column','workspace.default.many_tags.c0',value,1,'column-0',ctx)) as {revision:number}).revision,2);
    assert.deepEqual(await w.run(A,s=>service.get(s,owner,'tags','column','workspace.default.many_tags.c0',{tags:[]},ctx)),{tags:[],revision:3});
  } finally {await w.close();}
});
