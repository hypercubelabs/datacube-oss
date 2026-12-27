import test from 'node:test';
import assert from 'node:assert/strict';
import {unwrap} from '@datacube/catalog';
import type {ObjectTypeRequest,TypedValue} from '@datacube/contracts-ts';
import {A,WS,buildWorld,ctx,modeler,str} from './world.ts';
import {geoPage} from '../../src/geo.ts';
import {setTimeout as delay} from 'node:timers/promises';

test('rich properties: typed JSON projection, pinada constraints, atomic writing and preservation in reprojection',async()=>{
  const w=await buildWorld();
  try{
    for(const kind of ['value-type','shared-property'])await w.rule(A,{policyId:`rich-create-${kind}`,subject:{kind:'human',id:'modeler'},resource:{kind},operations:['create']});
    const code=unwrap(await w.run(A,s=>w.ontology.saveRegistry(s,modeler(), 'value-type',{id:'example-code',name:'Example code',column:{name:'code',type:'string',nullable:false},constraints:{pattern:'^EX-[A-Z0-9-]+$'}},null,null,'rich-code',ctx)));
    const keywords=unwrap(await w.run(A,s=>w.ontology.saveRegistry(s,modeler(),'shared-property',{id:'example-keywords',displayName:'Keywords',column:{name:'keywords',type:'array',nullable:true,elementType:{type:'string'}},constraints:{maxItems:3}},null,null,'rich-keywords',ctx)));
    const privateMedia=JSON.stringify({volume:{tenantId:A,workspaceId:WS,kind:'volume',id:'private-example-volume',version:'1'},path:'private-example-photo.png',revision:1,digest:`sha256:${'a'.repeat(64)}`});
    const ds=await w.dataset(A,'rich-example'),schema={schemaVersion:'s1',columns:[{name:'orderId',type:'string' as const,nullable:false},{name:'status',type:'string' as const,nullable:false},{name:'region',type:'string' as const,nullable:false}]};
    const snapshot=await w.commit(A,ds,{expected:null,next:'s1',rows:[[str('EX-I001'),str('{"condition":"Stable","checked_on":"2026-10-30"}'),str(privateMedia)]],schema});
    const spec:ObjectTypeRequest={typeId:'example-rich-item',identifierProperty:'orderId',properties:[
      {column:schema.columns[0]!,owner:'source',derivation:null,valueType:code.ref},
      {column:{name:'status',type:'struct',nullable:false,fields:[{name:'condition',type:{type:'string'},nullable:false},{name:'checked_on',type:{type:'date'},nullable:true}]},owner:'source',sourceEncoding:'json',derivation:null},
      {column:{name:'keywords',type:'array',nullable:true,elementType:{type:'string'}},owner:'operational',derivation:null,sharedProperty:keywords.ref},
      {column:{name:'area',type:'geometry',nullable:true,crs:'EPSG:4326'},owner:'operational',derivation:null},
      {column:{name:'region',type:'media',nullable:false,allowedVolumeIds:[]},owner:'source',sourceEncoding:'json',derivation:null},
      {column:{name:'latitude',type:'double',nullable:true},owner:'operational',derivation:null},
      {column:{name:'longitude',type:'double',nullable:true},owner:'operational',derivation:null},
    ],interfaces:[],relations:[],projection:{dataset:snapshot.outputs[0]!.resource,strategy:'materialized'}};
    const created=await w.createType(A,spec,'rich-type');
    assert.equal(created.properties.find(property=>property.column.name==='keywords')?.displayName,'Keywords','shared metadata comes from its pinned definition');
    await w.run(A,s=>w.ontology.projectType(s,WS,spec.typeId,ctx));
    const get=()=>w.run(A,async s=>unwrap(await w.ontology.getObject(s,modeler(),'example-rich-item:EX-I001',ctx)));
    let item=await get();assert.equal(item.properties.status?.type,'struct');assert.equal(item.properties.region?.type,'null');
    const tags:TypedValue={type:'array',value:[str('archive'),str('example')]};
    const area:TypedValue={type:'geometry',encoding:'wkt',crs:'EPSG:4326',value:'POLYGON ((0 0, 1 0, 1 1, 0 0))'};
    await w.run(A,s=>w.ontology.writeOperational(s,modeler(),item.object.objectId,{keywords:tags,area,latitude:{type:'double',value:'-23.55'},longitude:{type:'double',value:'-46.63'}},item.object.revision,ctx));
    item=await get();
    const runtime={cursorKey:w.cursorKey,policy:{versionKey:w.policyKey},catalog:w.catalog,reader:w.reader,cursorTtlSeconds:600,now:()=>w.clock.current};
    const geo={type:created.ref,filters:[],latitudeProperty:'latitude',longitudeProperty:'longitude',bounds:{west:-50,east:-40,south:-30,north:-20},cursor:null,select:['orderId','region']};
    const mapped=unwrap(await w.run(A,s=>geoPage(runtime,s,modeler(),geo,ctx)));
    assert.equal(mapped.matchedCount,1);assert.equal(mapped.features[0]!.properties?.region?.type,'null');assert.ok(!JSON.stringify(mapped).includes('private-example-photo'));
    assert.equal(unwrap(await w.run(A,s=>geoPage(runtime,s,modeler(),{...geo,q:'private-example-photo'},ctx))).matchedCount,0,'private reference text cannot influence map search');
    await assert.rejects(w.run(A,s=>w.ontology.writeOperational(s,modeler(),item.object.objectId,{keywords:{type:'array',value:[str('a'),str('b'),str('c'),str('d')]}},item.object.revision,ctx)));
    assert.deepEqual((await get()).properties.keywords,tags);
    await w.commit(A,ds,{expected:'s1',next:'s2',rows:[[str('EX-I001'),str('{"condition":"Inspected","checked_on":"2026-10-30"}'),str(privateMedia)]],schema});
    await w.run(A,s=>w.ontology.projectType(s,WS,spec.typeId,ctx));
    assert.deepEqual((await get()).properties.keywords,tags);assert.deepEqual((await get()).properties.area,area);
    // Force the race: a writer has validated and updated under v1, but its transaction is not committed.
    item=await get();await w.run(A,s=>w.ontology.writeOperational(s,modeler(),item.object.objectId,{keywords:{type:'array',value:[str('archive')]}},item.object.revision,ctx));
    const stricter=unwrap(await w.run(A,s=>w.ontology.saveRegistry(s,modeler(),'shared-property',{id:'example-keywords',displayName:'Keywords v2',column:{name:'keywords',type:'array',nullable:true,elementType:{type:'string'}},constraints:{maxItems:1}},1,'example-keywords','rich-keywords-v2',ctx)));
    assert.equal(unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),spec.typeId,'current',ctx))).properties.find(property=>property.column.name==='keywords')?.displayName,'Keywords','new shared metadata does not silently replace a pinned version');
    let release!:()=>void,ready!:()=>void;
    const hold=new Promise<void>(resolve=>release=resolve),written=new Promise<void>(resolve=>ready=resolve);
    item=await get();
    const writing=w.run(A,async s=>{await w.ontology.writeOperational(s,modeler(),item.object.objectId,{keywords:tags},item.object.revision,ctx);ready();await hold;});
    await written;
    const next={...spec,properties:spec.properties.map(property=>property.column.name==='keywords'?{...property,sharedProperty:stricter.ref}:property)};
    const publishing=w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),spec.typeId,next,1,'rich-type-stricter',ctx));
    const rejected=assert.rejects(publishing);
    try{
      let waiting=false;
      for(let n=0;n<100&&!waiting;n++){waiting=!!(await w.testDb.admin.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'")).rowCount;if(!waiting)await delay(20);}
      assert.ok(waiting,'publishing must wait for an in-flight writer before checking existing values');
    }finally{release();}
    await writing;await rejected;
    assert.deepEqual((await get()).properties.keywords,tags);
    await w.commit(A,ds,{expected:'s2',next:'s3',rows:[[str('BAD'),str('{"condition":"Stable","checked_on":"2026-10-30"}'),str(privateMedia)]],schema});
    await assert.rejects(w.run(A,s=>w.ontology.projectType(s,WS,spec.typeId,ctx)));
    assert.deepEqual((await get()).properties.keywords,tags,'projection failure cannot partially replace objects');
  }finally{await w.close();}
});
