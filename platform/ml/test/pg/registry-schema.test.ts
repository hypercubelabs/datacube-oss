// DAT-248 (CAT-21): The Schema Models tab in Catalog Explorer lists only the models of that schema, follows the renamed schema and
// shows nothing to those who do not read schema.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildWorld,A,human,ctx} from '../../../catalog/test/pg/world.ts';
import {unwrap} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import {createRegisteredModelsService} from '../../src/index.ts';

test('Schema models: filter by catalog.schema, rename keeps and those who do not read schema do not see',async()=>{
 const w=await buildWorld();try{
  const admin=human('admin',A,['admins']),bob=human('bob'),ml=createRegisteredModelsService({catalog:w.catalog,policy:{versionKey:w.policyKey},cursorKey:w.cursorKey});
  for(const kind of ['catalog','schema'])await w.rule(A,{policyId:'admin-'+kind,subject:{kind:'group',id:'admins'},resource:{kind},operations:['create','read','write','delete','use_catalog','use_schema','create_schema']});
  await w.run(A,async s=>{unwrap(await w.catalog.createCatalog(s,admin,{name:'lab'},'catalog',ctx));unwrap(await w.catalog.createSchema(s,admin,'lab',{name:'ml'},'schema-ml',ctx));unwrap(await w.catalog.createSchema(s,admin,'lab',{name:'other'},'schema-other',ctx));});
  for(const name of ['lab.ml.humidity','lab.ml.pressure','lab.other.wind'])await w.run(A,async s=>unwrap(await ml.create(s,admin,{registry:'catalog',name},'model-'+name,ctx)));
  const names=async(who:typeof admin,schema:string)=>(await w.run(A,s=>ml.list(s,who,{registry:'catalog',schema,sort:'name'},ctx))).items.map(m=>m.name).sort();
  assert.deepEqual(await names(admin,'lab.ml'),['humidity','pressure']);
  assert.deepEqual(await names(admin,'lab.other'),['wind']);
  assert.deepEqual(await names(admin,'lab.missing'),[],'missing schema: empty list');
  assert.deepEqual(await names(bob,'lab.ml'),[],'without schema reading: nothing appears');
  // Rename schema takes the models together.
  await w.run(A,async s=>unwrap(await w.catalog.updateSchemaMetadata(s,admin,'lab','ml',{name:'registry'},1,'rename-schema',ctx)));
  assert.deepEqual(await names(admin,'lab.registry'),['humidity','pressure']);
  assert.deepEqual(await names(admin,'lab.ml'),[]);
  // The filter only applies to the Catalog registration and with a qualified name.
  await assert.rejects(w.run(A,s=>ml.list(s,admin,{registry:'workspace',schema:'lab.registry'} as never,ctx)),(e:unknown)=>e instanceof Refusal&&e.status===400);
  await assert.rejects(w.run(A,s=>ml.list(s,admin,{registry:'catalog',schema:'Lab.ml'},ctx)),(e:unknown)=>e instanceof Refusal&&e.status===400);
 }finally{await w.close();}
});
