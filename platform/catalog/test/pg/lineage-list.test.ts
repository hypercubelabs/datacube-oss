import test from 'node:test';
import assert from 'node:assert/strict';
import { unwrap } from '../../src/index.ts';
import { A,buildWorld,ctx,digestOf,human,WS } from './world.ts';

test('S6 publications legated: columns authorized, masked and reading prior to rename does not resurrect',async()=>{
 const w=await buildWorld(),ana=human('ana'),admin=human('admin',A,['admins']);
 const noRuntime=async()=>false;
 try{
  const raw=await w.asset(A,'dataset','Bruto S6'),out=await w.asset(A,'dataset','Saída S6');
  const source=await w.commit(A,raw.ref.id,{expected:null,next:'raw1'});
  const lineage={transformationDigest:digestOf('7'),inputs:source.outputs,columns:[{input:'id',output:'id'},{input:'amount',output:'amount'}]};
  await w.commit(A,out.ref.id,{expected:null,next:'out1',run:'legacy-publication',lineage});
  for(const asset of [raw,out])await w.rule(A,{policyId:'ana-'+asset.ref.id,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:asset.ref.id},operations:['read'],allowedColumns:['id']});
  const get=(id:string,q={})=>w.run(A,s=>w.catalog.listDatasetLineage(s,ana,id,q,noRuntime,ctx)).then(unwrap);
  const page=await get(raw.ref.id);assert.equal(page.items.length,1);const first=page.items[0]!;assert.ok(!('masked' in first));assert.deepEqual(first,{kind:'table',id:out.ref.id,name:'Saída S6',direction:'downstream',lastActivityAt:first.lastActivityAt,columns:[{input:'id',output:'id'}]});
  assert.equal((await get(out.ref.id)).items[0]!.direction,'upstream');
  assert.equal((await get(raw.ref.id,{columns:['id']})).items.length,1);assert.deepEqual((await get(raw.ref.id,{columns:['amount']})).items,[]);
  await w.rule(A,{policyId:'ana-'+out.ref.id,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:out.ref.id},operations:['read'],expiresAt:new Date(0)});
  assert.deepEqual((await get(raw.ref.id)).items,[{masked:true,direction:'downstream'}]);
  for(const kind of ['catalog','schema'])await w.rule(A,{policyId:'admin-'+kind,subject:{kind:'human',id:'admin'},resource:{kind},operations:['create','read','write']});
  unwrap(await w.run(A,s=>w.catalog.createCatalog(s,admin,{name:'s6'},'catalog',ctx)));unwrap(await w.run(A,s=>w.catalog.createSchema(s,admin,'s6',{name:'old'},'schema',ctx)));
  await w.run(A,s=>w.catalog.registerTable(s,WS,{catalog:'s6',schema:'old',table:'source',datasetId:raw.ref.id,createdBy:'admin',now:w.clock.current}));
  unwrap(await w.run(A,s=>w.catalog.updateSchemaMetadata(s,admin,'s6','old',{name:'new'},1,'rename',ctx)));
  w.clock.current=new Date(Date.now()+1000);
  // Import initiated before rename, published later, without proof of the reading moment.
  await w.commit(A,out.ref.id,{expected:'out1',next:'out2',run:'legacy-late-publication',lineage});
  assert.deepEqual((await get(raw.ref.id)).items,[]);
  const fromOut=unwrap(await w.run(A,s=>w.catalog.listDatasetLineage(s,admin,out.ref.id,{},noRuntime,ctx)));assert.deepEqual(fromOut.items,[]);
 }finally{await w.close();}
});
